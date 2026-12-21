import { z } from "zod";
import { audited, type AuditActor } from "./audit.js";
import { isRefusal } from "./claims.js";
import { type Condition, CONDITION_LIMIT, type ConditionChange, type ConditionMove, type ConditionOwner, type NewCondition } from "./conditions.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { currentRequestId } from "./log.js";
import { ROLES, type Role } from "./roles.js";

export type ConditionStore = {
  /** The conditions of one claim of the organisation, in id order. */
  list(organisationId: number, claimId: number): Promise<Condition[]>;
  /** One condition, only on that claim of that organisation. */
  find(organisationId: number, claimId: number, conditionId: number): Promise<Condition | undefined>;
  /** The people of the organisation with one of these roles, in id order. */
  owners(organisationId: number, roles: readonly Role[]): Promise<ConditionOwner[]>;
  /**
   * Adds an open condition to an undecided claim of the organisation with fewer than the most conditions, by the person
   * of the organisation with this email when their role is one of `adderRoles`, owned by a person with one of
   * `ownerRoles` or nobody, from an active library entry of the organisation or none. Nothing when nothing was added.
   */
  add(
    organisationId: number,
    claimId: number,
    condition: NewCondition,
    adderEmail: string,
    adderRoles: readonly Role[],
    ownerRoles: readonly Role[],
    actor: AuditActor,
  ): Promise<Condition | undefined>;
  /**
   * Changes the owner or due day of a condition of an undecided claim whose version is still `version`, by a person of
   * the organisation with one of `roles`, to an owner with one of `ownerRoles` or nobody, when something differs.
   * Nothing when nothing changed.
   */
  change(
    organisationId: number,
    claimId: number,
    conditionId: number,
    change: ConditionChange,
    version: number,
    changerEmail: string,
    roles: readonly Role[],
    ownerRoles: readonly Role[],
    actor: AuditActor,
  ): Promise<Condition | undefined>;
  /**
   * Moves a condition of an undecided claim whose status is still `move.from` and version still `version`, by a person
   * of the organisation with one of `roles`, and keeps the note. Nothing when nothing changed.
   */
  move(
    organisationId: number,
    claimId: number,
    conditionId: number,
    move: ConditionMove,
    version: number,
    note: string | null,
    moverEmail: string,
    roles: readonly Role[],
    actor: AuditActor,
  ): Promise<Condition | undefined>;
};

// Every read names the organisation and the claim, and the people are looked up inside the same organisation.
const SELECT = `
  SELECT claim_conditions.id, claim_conditions.claim_id AS "claimId", claim_conditions.title, claim_conditions.reason, claim_conditions.blocking,
    claim_conditions.status, claim_conditions.status_note AS "statusNote", claim_conditions.owner_id AS "ownerId", owners.name AS owner,
    claim_conditions.due_on::text AS "dueOn", creators.name AS "createdBy",
    to_char(claim_conditions.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "createdOn", claim_conditions.version,
    claim_conditions.template_id AS "templateId"
  FROM claim_conditions
  LEFT JOIN people AS owners ON owners.tenant_id = claim_conditions.tenant_id AND owners.id = claim_conditions.owner_id
  LEFT JOIN people AS creators ON creators.tenant_id = claim_conditions.tenant_id AND creators.id = claim_conditions.created_by
`;

const LIST = `${SELECT}
  WHERE claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2
  ORDER BY claim_conditions.id
`;

const FIND = `${SELECT}
  WHERE claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2 AND claim_conditions.id = $3
`;

const OWNERS = `
  SELECT id, name, role
  FROM people
  WHERE tenant_id = $1 AND role = ANY($2::text[])
  ORDER BY id
`;

// Before an add, its claim is locked inside the organisation, in a statement of its own, so the adds of one claim run
// one after another: the count of the next one sees the condition of the one before, and the most always holds.
const LOCK_CLAIM = `
  SELECT claims.id
  FROM claims
  WHERE claims.tenant_id = $1 AND claims.id = $2
  FOR UPDATE
`;

// One statement, after the lock: the claim, the person who adds, the owner with their roles and the library entry are
// all looked up inside the organisation, and only an undecided claim with fewer than the most conditions takes one,
// from an entry that is active at that moment or none. The values come as sent, copied from the entry by the person;
// the entry is never read again. The status, the version and the moment are the database's, and its triggers check
// the claim again and record the change; this statement writes neither.
const ADD = `
  INSERT INTO claim_conditions (tenant_id, claim_id, title, reason, blocking, owner_id, due_on, created_by, template_id)
  SELECT claims.tenant_id, claims.id, $3::text, $4::text, $5::boolean, $6::int, $7::date, adders.id, $11::int
  FROM claims
  JOIN people AS adders ON adders.tenant_id = claims.tenant_id AND adders.email = $8 AND adders.role = ANY($9::text[])
  WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')
    AND (SELECT count(*) FROM claim_conditions AS existing WHERE existing.tenant_id = $1 AND existing.claim_id = $2) < ${CONDITION_LIMIT}
    AND ($6::int IS NULL OR EXISTS (SELECT 1 FROM people AS owners WHERE owners.tenant_id = $1 AND owners.id = $6::int AND owners.role = ANY($10::text[])))
    AND ($11::int IS NULL OR EXISTS (SELECT 1 FROM condition_templates AS templates WHERE templates.tenant_id = $1 AND templates.id = $11::int AND templates.active))
  RETURNING claim_conditions.id
`;

// The owner, then the due day, each only when sent ($5 and $7 say so).
const NEW_OWNER = "CASE WHEN $5::boolean THEN $6::int ELSE claim_conditions.owner_id END";
const NEW_DUE = "CASE WHEN $7::boolean THEN $8::date ELSE claim_conditions.due_on END";

// One statement: the condition, its claim, the person who changes it and the new owner are all looked up inside the
// organisation. Only a condition of an undecided claim whose version is still the one the person saw changes, and only
// when the owner or the due day really differs, so of two changes at once only the first does: the second waits for its
// lock, then finds a new version. The trigger moves the version and the history records the change.
const CHANGE = `
  UPDATE claim_conditions
  SET owner_id = ${NEW_OWNER}, due_on = ${NEW_DUE}
  FROM claims, people AS changers
  WHERE claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2 AND claim_conditions.id = $3 AND claim_conditions.version = $4
    AND claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')
    AND changers.tenant_id = $1 AND changers.email = $9 AND changers.role = ANY($10::text[])
    AND (NOT $5::boolean OR $6::int IS NULL OR EXISTS (SELECT 1 FROM people AS owners WHERE owners.tenant_id = $1 AND owners.id = $6::int AND owners.role = ANY($11::text[])))
    AND (${NEW_OWNER}, ${NEW_DUE}) IS DISTINCT FROM (claim_conditions.owner_id, claim_conditions.due_on)
  RETURNING claim_conditions.id
`;

// One statement: the condition, its claim and the person who moves it are all looked up inside the organisation. Only
// a condition of an undecided claim whose status and version are still the ones the person saw moves, so of two moves at
// once only the first does. The trigger allows only the listed moves, moves the version and the history records it.
const MOVE = `
  UPDATE claim_conditions
  SET status = $5::text, status_note = $6::text
  FROM claims, people AS movers
  WHERE claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2 AND claim_conditions.id = $3 AND claim_conditions.version = $4
    AND claim_conditions.status = $7::text
    AND claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')
    AND movers.tenant_id = $1 AND movers.email = $8 AND movers.role = ANY($9::text[])
  RETURNING claim_conditions.id
`;

const conditionRow = z.object({
  id: z.int(),
  claimId: z.int(),
  title: z.string(),
  reason: z.string(),
  blocking: z.boolean(),
  // Any text, so a status written by a newer API never fails a read.
  status: z.string(),
  statusNote: z.string().nullable(),
  ownerId: z.int().nullable(),
  owner: z.string().nullable(),
  dueOn: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdOn: z.string(),
  version: z.int().min(1),
  templateId: z.int().nullable(),
});

const ownerRow = z.object({ id: z.int(), name: z.string(), role: z.enum(ROLES) });

const readRows = (rows: unknown[]): Condition[] => rows.map((row) => conditionRow.parse(row));

/**
 * The conditions in the database. Every write runs in a transaction of its own, which tells the triggers who writes and
 * in which request, and reads its answer on the same connection. A claim decided while the write waited for its lock
 * is refused by the database, which gives nothing, as when the statement found it decided.
 */
export function createConditionStore(query: Query, transaction: Transaction, requestId: () => string | undefined = currentRequestId): ConditionStore {
  const write = async (organisationId: number, claimId: number, actor: AuditActor, sql: string, values: unknown[], lockClaim = false) => {
    try {
      return await audited(transaction, actor, requestId(), async (inside) => {
        if (lockClaim) await inside(LOCK_CLAIM, [organisationId, claimId]);
        const { rows } = await inside(sql, values);
        const written = z.array(z.object({ id: z.int() })).parse(rows)[0];
        if (written === undefined) return undefined;
        const { rows: fresh } = await inside(FIND, [organisationId, claimId, written.id]);
        return readRows(fresh)[0];
      });
    } catch (error) {
      if (isRefusal(error, "claim_conditions_claim_undecided")) return undefined;
      throw error;
    }
  };
  return {
    async list(organisationId, claimId) {
      const { rows } = await query(LIST, [organisationId, claimId]);
      return readRows(rows);
    },
    async find(organisationId, claimId, conditionId) {
      const { rows } = await query(FIND, [organisationId, claimId, conditionId]);
      return readRows(rows)[0];
    },
    async owners(organisationId, roles) {
      const { rows } = await query(OWNERS, [organisationId, roles]);
      return rows.map((row) => ownerRow.parse(row));
    },
    add(organisationId, claimId, { title, reason, blocking, ownerId, dueOn, templateId }, adderEmail, adderRoles, ownerRoles, actor) {
      const values = [organisationId, claimId, title, reason, blocking, ownerId, dueOn, adderEmail.trim().toLowerCase(), adderRoles, ownerRoles, templateId];
      return write(organisationId, claimId, actor, ADD, values, true);
    },
    change(organisationId, claimId, conditionId, change, version, changerEmail, roles, ownerRoles, actor) {
      const values = [
        organisationId,
        claimId,
        conditionId,
        version,
        change.ownerId !== undefined,
        change.ownerId ?? null,
        change.dueOn !== undefined,
        change.dueOn ?? null,
        changerEmail.trim().toLowerCase(),
        roles,
        ownerRoles,
      ];
      return write(organisationId, claimId, actor, CHANGE, values);
    },
    move(organisationId, claimId, conditionId, { from, to }, version, note, moverEmail, roles, actor) {
      const values = [organisationId, claimId, conditionId, version, to, note, from, moverEmail.trim().toLowerCase(), roles];
      return write(organisationId, claimId, actor, MOVE, values);
    },
  };
}
