import { z } from "zod";
import { audited, type AuditActor } from "./audit.js";
import { type ConditionTemplate, type NewTemplate, TEMPLATE_LIMIT, type TemplateChange } from "./condition-library.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { currentRequestId } from "./log.js";
import { originalError } from "./migrations.js";
import type { Role } from "./roles.js";

/** What a write came to: the entry, a title another entry holds, or nothing when nothing changed for another reason. */
export type TemplateWrite = ConditionTemplate | { kind: "title-taken" } | undefined;

export type TemplateStore = {
  /** The entries of the organisation's library, active ones first, then by title in any letter case, then by id. */
  list(organisationId: number): Promise<ConditionTemplate[]>;
  /** One entry, only of that organisation. */
  find(organisationId: number, templateId: number): Promise<ConditionTemplate | undefined>;
  /**
   * Adds an active entry by the person of the organisation with this email when their role is one of `roles`, to a
   * library with fewer than the most entries and no entry of the same title in any letter case.
   */
  add(organisationId: number, template: NewTemplate, adderEmail: string, roles: readonly Role[], actor: AuditActor): Promise<TemplateWrite>;
  /**
   * Changes an entry whose version is still `version`, by a person of the organisation with one of `roles`, when
   * something differs and no other entry holds the new title.
   */
  change(
    organisationId: number,
    templateId: number,
    change: TemplateChange,
    version: number,
    changerEmail: string,
    roles: readonly Role[],
    actor: AuditActor,
  ): Promise<TemplateWrite>;
  /** How many entries the organisation's library holds. */
  count(organisationId: number): Promise<number>;
  /** Whether an entry of the organisation other than `exceptId` holds this title in any letter case. */
  titleTaken(organisationId: number, title: string, exceptId: number | null): Promise<boolean>;
};

// Every read names the organisation.
const SELECT = `
  SELECT condition_templates.id, condition_templates.title, condition_templates.reason, condition_templates.blocking,
    condition_templates.due_in_days AS "dueInDays", condition_templates.active, condition_templates.version
  FROM condition_templates
`;

const LIST = `${SELECT}
  WHERE condition_templates.tenant_id = $1
  ORDER BY condition_templates.active DESC, lower(condition_templates.title), condition_templates.id
`;

const FIND = `${SELECT}
  WHERE condition_templates.tenant_id = $1 AND condition_templates.id = $2
`;

const COUNT = "SELECT count(*)::int AS n FROM condition_templates WHERE condition_templates.tenant_id = $1";

const TITLE_TAKEN = `
  SELECT EXISTS (
    SELECT 1 FROM condition_templates
    WHERE condition_templates.tenant_id = $1 AND lower(condition_templates.title) = lower($2::text) AND ($3::int IS NULL OR condition_templates.id <> $3::int)
  ) AS taken
`;

// Before an add, the organisation's library is locked until the transaction ends, in a statement of its own, so the
// adds of one organisation run one after another: the count of the next one sees the entry of the one before, and the
// most always holds. A lock of its own, because the API's user may only read the row of the organisation.
const LOCK_LIBRARY = "SELECT pg_advisory_xact_lock(hashtext('condition_templates'), $1::int)";

// One statement, after the lock: the person who adds is looked up inside the organisation, and only a library with
// room and without the title takes the entry. Two of the same title at once also meet the unique index. Active, the
// version and the moment are the database's, and its trigger records the change.
const ADD = `
  INSERT INTO condition_templates (tenant_id, title, reason, blocking, due_in_days)
  SELECT people.tenant_id, $2::text, $3::text, $4::boolean, $5::int
  FROM people
  WHERE people.tenant_id = $1 AND people.email = $6 AND people.role = ANY($7::text[])
    AND (SELECT count(*) FROM condition_templates AS existing WHERE existing.tenant_id = $1) < ${TEMPLATE_LIMIT}
    AND NOT EXISTS (SELECT 1 FROM condition_templates AS same WHERE same.tenant_id = $1 AND lower(same.title) = lower($2::text))
  RETURNING condition_templates.id
`;

// Each field only when sent ($4, $6, $8, $10 and $12 say so).
const NEW_TITLE = "CASE WHEN $4::boolean THEN $5::text ELSE condition_templates.title END";
const NEW_REASON = "CASE WHEN $6::boolean THEN $7::text ELSE condition_templates.reason END";
const NEW_BLOCKING = "CASE WHEN $8::boolean THEN $9::boolean ELSE condition_templates.blocking END";
const NEW_DUE = "CASE WHEN $10::boolean THEN $11::int ELSE condition_templates.due_in_days END";
const NEW_ACTIVE = "CASE WHEN $12::boolean THEN $13::boolean ELSE condition_templates.active END";

// One statement: the entry and the person who changes it are looked up inside the organisation. Only an entry whose
// version is still the one the person saw changes, only when something really differs, and only to a title no other
// entry holds, so of two changes at once only the first does: the second waits for its lock, then finds a new version.
// The trigger moves the version and the history records the change.
const CHANGE = `
  UPDATE condition_templates
  SET title = ${NEW_TITLE}, reason = ${NEW_REASON}, blocking = ${NEW_BLOCKING}, due_in_days = ${NEW_DUE}, active = ${NEW_ACTIVE}
  FROM people AS changers
  WHERE condition_templates.tenant_id = $1 AND condition_templates.id = $2 AND condition_templates.version = $3
    AND changers.tenant_id = $1 AND changers.email = $14 AND changers.role = ANY($15::text[])
    AND NOT EXISTS (SELECT 1 FROM condition_templates AS same WHERE same.tenant_id = $1 AND same.id <> $2 AND lower(same.title) = lower(${NEW_TITLE}))
    AND (${NEW_TITLE}, ${NEW_REASON}, ${NEW_BLOCKING}, ${NEW_DUE}, ${NEW_ACTIVE})
      IS DISTINCT FROM (condition_templates.title, condition_templates.reason, condition_templates.blocking, condition_templates.due_in_days, condition_templates.active)
  RETURNING condition_templates.id
`;

const templateRow = z.object({
  id: z.int(),
  title: z.string(),
  reason: z.string(),
  blocking: z.boolean(),
  dueInDays: z.int().nullable(),
  active: z.boolean(),
  version: z.int().min(1),
});

const readRows = (rows: unknown[]): ConditionTemplate[] => rows.map((row) => templateRow.parse(row));

/** Whether the database refused a second entry of the same title in the organisation. */
function isTitleTaken(error: unknown): boolean {
  const cause = originalError(error);
  if (typeof cause !== "object" || cause === null || !("code" in cause) || !("constraint" in cause)) return false;
  return cause.code === "23505" && cause.constraint === "condition_templates_tenant_id_title";
}

/**
 * The library in the database. Every write runs in a transaction of its own, which tells the triggers who writes and
 * in which request, and reads its answer on the same connection.
 */
export function createTemplateStore(query: Query, transaction: Transaction, requestId: () => string | undefined = currentRequestId): TemplateStore {
  const write = async (organisationId: number, actor: AuditActor, sql: string, values: unknown[], lock = false): Promise<TemplateWrite> => {
    try {
      return await audited(transaction, actor, requestId(), async (inside) => {
        if (lock) await inside(LOCK_LIBRARY, [organisationId]);
        const { rows } = await inside(sql, values);
        const written = z.array(z.object({ id: z.int() })).parse(rows)[0];
        if (written === undefined) return undefined;
        const { rows: fresh } = await inside(FIND, [organisationId, written.id]);
        return readRows(fresh)[0];
      });
    } catch (error) {
      if (isTitleTaken(error)) return { kind: "title-taken" };
      throw error;
    }
  };
  return {
    async list(organisationId) {
      const { rows } = await query(LIST, [organisationId]);
      return readRows(rows);
    },
    async find(organisationId, templateId) {
      const { rows } = await query(FIND, [organisationId, templateId]);
      return readRows(rows)[0];
    },
    add(organisationId, { title, reason, blocking, dueInDays }, adderEmail, roles, actor) {
      return write(organisationId, actor, ADD, [organisationId, title, reason, blocking, dueInDays, adderEmail.trim().toLowerCase(), roles], true);
    },
    change(organisationId, templateId, change, version, changerEmail, roles, actor) {
      const values = [
        organisationId,
        templateId,
        version,
        change.title !== undefined,
        change.title ?? null,
        change.reason !== undefined,
        change.reason ?? null,
        change.blocking !== undefined,
        change.blocking ?? null,
        change.dueInDays !== undefined,
        change.dueInDays ?? null,
        change.active !== undefined,
        change.active ?? null,
        changerEmail.trim().toLowerCase(),
        roles,
      ];
      return write(organisationId, actor, CHANGE, values);
    },
    async count(organisationId) {
      const { rows } = await query(COUNT, [organisationId]);
      return z.object({ n: z.int() }).parse(rows[0]).n;
    },
    async titleTaken(organisationId, title, exceptId) {
      const { rows } = await query(TITLE_TAKEN, [organisationId, title, exceptId]);
      return z.object({ taken: z.boolean() }).parse(rows[0]).taken;
    },
  };
}
