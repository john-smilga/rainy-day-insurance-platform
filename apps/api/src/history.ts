// The history of one claim, as people may see it. Plan 30's triggers write the audit log; this only reads it.

import { z } from "zod";
import { AUDIT_ACTIONS, type AUDIT_FIELDS, type AuditAction } from "./audit.js";
import { type Answer, CLAIM_STATUSES, type ClaimStore, DEFAULT_LIMIT, limitParam, NOTE_LIMIT } from "./claims.js";
import { NAME_LIMIT, SIZE_LIMIT, STORED_TYPES } from "./documents/documents.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import type { Query } from "./fill-database.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";

/** Who made a change: a person of the organisation, the system itself, or nobody the database was told of. */
export type HistoryActor = { kind: "person"; id: number } | { kind: "system" } | { kind: "unknown" };

/** One change of a claim, with only the values of `HISTORY_FIELDS`. */
export type HistoryEntry = {
  /** The id of the audit row, as text, since it can be larger than a number holds exactly. */
  id: string;
  action: string;
  /** ISO 8601, in UTC. */
  occurredAt: string;
  actor: HistoryActor;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

/** The names of the people a page mentions, as actor or as owner. */
export type HistoryPerson = { id: number; name: string };

export type HistoryPage = { data: HistoryEntry[]; people: HistoryPerson[]; nextCursor: string | null };

/** Where a page starts: after the audit row with this id, of this claim. */
export type HistoryCursor = { claimId: number; id: string };

/** A row of the audit log as the store reads it. */
export type AuditRow = {
  id: string;
  action: string;
  actorType: "person" | "system" | "unknown";
  actorId: number | null;
  oldValues: unknown;
  newValues: unknown;
  occurredAt: Date;
};

/** Text counted in code points, as PostgreSQL's char_length does, so an emoji is one character. */
const codePoints = (least: number, most: number) =>
  z.string().refine((text) => {
    const length = [...text].length;
    return length >= least && length <= most;
  });

const ownerId = z.int().min(1).max(LARGEST_ID).nullable();
const status = z.enum(CLAIM_STATUSES);
const fileName = codePoints(1, NAME_LIMIT);
const contentType = z.enum(STORED_TYPES);
const sizeBytes = z.int().min(1).max(SIZE_LIMIT);

type Allowed = { [Action in AuditAction]: Partial<Record<(typeof AUDIT_FIELDS)[Action][number], z.ZodType>> };

/**
 * Only these keys of an audit row leave the API, each checked on its own; everything else in the row stays inside. The
 * description, the policy, the filer, the uploader and the decider are left out: the claim page shows the first ones,
 * and the actor of the row is the person who filed, uploaded or decided.
 */
export const HISTORY_FIELDS: Allowed = {
  "claim.filed": { amountCents: z.int(), reportedOn: z.iso.date(), channel: codePoints(1, 40) },
  "claim.decided": { status, decisionNote: codePoints(1, NOTE_LIMIT).nullable(), decidedOn: z.iso.date().nullable() },
  "claim.owner_changed": { ownerId },
  "document.uploaded": { fileName, contentType, sizeBytes },
  "claim.recorded": { status, ownerId },
  "document.recorded": { fileName, contentType, sizeBytes },
};

const isAuditAction = (action: string): action is AuditAction => AUDIT_ACTIONS.some((known) => known === action);

/**
 * The allowed values of an action, each kept only when it passes its check. Nothing for a value that is not an object,
 * and for an action this API does not know.
 */
export function pickFields(action: string, values: unknown): Record<string, unknown> | null {
  if (!isAuditAction(action) || typeof values !== "object" || values === null || Array.isArray(values)) return null;
  const given = new Map(Object.entries(values));
  const picked: Record<string, unknown> = {};
  for (const [key, check] of Object.entries<z.ZodType | undefined>(HISTORY_FIELDS[action])) {
    if (check === undefined || !given.has(key)) continue;
    const parsed = check.safeParse(given.get(key));
    if (parsed.success) picked[key] = parsed.data;
  }
  return picked;
}

/** The largest id of a bigint column. */
const LARGEST_AUDIT_ID = 9_223_372_036_854_775_807n;

const cursorShape = z.object({
  c: z.int(),
  // One check, so the number is only made from text that is digits.
  i: z.string().refine((id) => /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= LARGEST_AUDIT_ID),
});

/** The cursor as opaque text for the address. */
export function encodeHistoryCursor({ claimId, id }: HistoryCursor): string {
  return Buffer.from(JSON.stringify({ c: claimId, i: id })).toString("base64url");
}

/** The cursor in this text, or nothing when it is not one this API made. */
export function decodeHistoryCursor(text: string): HistoryCursor | undefined {
  if (!/^[\w-]+$/.test(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = cursorShape.safeParse(value);
  return parsed.success ? { claimId: parsed.data.c, id: parsed.data.i } : undefined;
}

// Not strict: a field of another name is dropped, as in the claim list.
const historyQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: limitParam.optional(),
});

const MESSAGES = {
  limit: "Ask for 1 to 50 entries at a time.",
  cursor: "This page link is not valid. Start again from the first page.",
} as const;

const badInput = (field: keyof typeof MESSAGES): ErrorAnswer => apiError("bad_request", { field, message: MESSAGES[field] });

/** The query string of a history page, checked. A cursor of another claim is refused. */
export function readHistoryQuery(query: unknown, claimId: number): { ok: true; after: string | null; limit: number } | { ok: false; answer: ErrorAnswer } {
  const parsed = historyQuery.safeParse(query);
  if (!parsed.success) {
    const [name] = parsed.error.issues[0]?.path ?? [];
    return { ok: false, answer: badInput(name === "cursor" ? "cursor" : "limit") };
  }
  const { cursor, limit = DEFAULT_LIMIT } = parsed.data;
  if (cursor === undefined) return { ok: true, after: null, limit };
  const after = decodeHistoryCursor(cursor);
  if (after === undefined || after.claimId !== claimId) return { ok: false, answer: badInput("cursor") };
  return { ok: true, after: after.id, limit };
}

export type HistoryStore = {
  /** Up to `limit` audit rows of one claim of the organisation, newest first, below the id `after`. */
  list(organisationId: number, claimId: number, after: string | null, limit: number): Promise<AuditRow[]>;
  /** The names of these people of the organisation, in id order. */
  names(organisationId: number, ids: number[]): Promise<HistoryPerson[]>;
};

// Every read names the organisation, and the list also the claim, so a row of another organisation is never read. The
// order names the column, not the text `id` of the answer, which would put 99 after 100.
const LIST = `
  SELECT audit_log.id::text AS id, audit_log.action, audit_log.actor_type AS "actorType", audit_log.actor_id AS "actorId",
    audit_log.old_values AS "oldValues", audit_log.new_values AS "newValues", audit_log.occurred_at AS "occurredAt"
  FROM audit_log
  WHERE audit_log.tenant_id = $1 AND audit_log.claim_id = $2 AND ($3::bigint IS NULL OR audit_log.id < $3::bigint)
  ORDER BY audit_log.id DESC
  LIMIT $4
`;

const NAMES = `
  SELECT id, name
  FROM people
  WHERE tenant_id = $1 AND id = ANY($2::int[])
  ORDER BY id
`;

const auditRow = z.object({
  id: z.string().regex(/^[1-9]\d*$/),
  action: z.string(),
  actorType: z.enum(["person", "system", "unknown"]),
  actorId: z.int().nullable(),
  oldValues: z.unknown(),
  newValues: z.unknown(),
  occurredAt: z.date(),
});

const personRow = z.object({ id: z.int(), name: z.string() });

/** The history in the database. A row of another shape fails, which answers 503 as any database fault does. */
export function createHistoryStore(query: Query): HistoryStore {
  return {
    async list(organisationId, claimId, after, limit) {
      const { rows } = await query(LIST, [organisationId, claimId, after, limit]);
      return rows.map((row) => auditRow.parse(row));
    },
    async names(organisationId, ids) {
      if (ids.length === 0) return [];
      const { rows } = await query(NAMES, [organisationId, ids]);
      return rows.map((row) => personRow.parse(row));
    },
  };
}

/** A database row of a person names nobody when its id is missing, which the table does not allow. */
function actorOf({ actorType, actorId }: AuditRow): HistoryActor {
  if (actorType === "person" && actorId !== null) return { kind: "person", id: actorId };
  return actorType === "system" ? { kind: "system" } : { kind: "unknown" };
}

function entryOf(row: AuditRow): HistoryEntry {
  return {
    id: row.id,
    action: row.action,
    occurredAt: row.occurredAt.toISOString(),
    actor: actorOf(row),
    before: pickFields(row.action, row.oldValues),
    after: pickFields(row.action, row.newValues),
  };
}

/** Every person an entry names: its actor and the owners before and after. */
function peopleIn(entry: HistoryEntry): number[] {
  const ids = [entry.before?.ownerId, entry.after?.ownerId].filter((id): id is number => typeof id === "number");
  return entry.actor.kind === "person" ? [entry.actor.id, ...ids] : ids;
}

export type HistoryParts = { find: FindOrganisation; claims: ClaimStore; history: HistoryStore };

/**
 * One page of a claim's history, newest first. The claim must be one of the organisation: a claim of another is as
 * unknown as one that does not exist, and its rows are never read. One more row than asked for tells whether another
 * page follows, and nothing of it is answered.
 */
export async function answerHistory(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  query: unknown,
  { find, claims, history }: HistoryParts,
): Promise<Answer<HistoryPage>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readHistoryQuery(query, id);
  if (!read.ok) return read.answer;
  if ((await claims.find(checked.id, id)) === undefined) return apiError("not_found");
  const rows = await history.list(checked.id, id, read.after, read.limit + 1);
  const shown = rows.slice(0, read.limit);
  const data = shown.map(entryOf);
  const ids = [...new Set(data.flatMap(peopleIn))].toSorted((first, second) => first - second);
  const people = ids.length === 0 ? [] : await history.names(checked.id, ids);
  const last = shown.at(-1);
  const nextCursor = rows.length > read.limit && last ? encodeHistoryCursor({ claimId: id, id: last.id }) : null;
  return { status: 200, body: { data, people, nextCursor } };
}
