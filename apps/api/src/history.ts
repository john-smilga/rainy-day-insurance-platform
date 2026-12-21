// The history of one claim, as people may see it. Plan 30's triggers write the audit log; this only reads it.

import { z } from "zod";
import { AUDIT_ACTIONS, type AUDIT_FIELDS, type AuditAction } from "./audit.js";
import { type Answer, CLAIM_STATUSES, type ClaimStore, DEFAULT_LIMIT, limitParam, NOTE_LIMIT, PLACE_LIMIT } from "./claims.js";
import { NAME_LIMIT, SIZE_LIMIT, STORED_TYPES, type StoredType } from "./documents/documents.js";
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
const incidentOn = z.iso.date().nullable();
const incidentPlace = codePoints(1, PLACE_LIMIT).nullable();
// A format, not the list, so a cause added later still shows.
const cause = z
  .string()
  .max(40)
  .regex(/^[a-z]+(_[a-z]+)*$/)
  .nullable();
const incident = { incidentOn, incidentPlace, cause };
// A format, not the list, so a stage added later still shows.
const stage = z
  .string()
  .max(40)
  .regex(/^[a-z]+(_[a-z]+)*$/);

const title = codePoints(1, 120);
const reason = codePoints(1, 1_000);
const statusNote = codePoints(1, 1_000).nullable();
const dueOn = z.iso.date().nullable();
// A format, not the list, so a status of a condition added later still shows.
const conditionStatus = z
  .string()
  .max(40)
  .regex(/^[a-z]+(_[a-z]+)*$/);

const link = { linkId: z.int().min(1).max(LARGEST_ID), title, documentId: z.uuid(), fileName };

const template = { title, reason, blocking: z.boolean(), dueInDays: z.int().min(1).max(365).nullable(), active: z.boolean() };

type Allowed = { [Action in AuditAction]: Partial<Record<(typeof AUDIT_FIELDS)[Action][number], z.ZodType>> };

/**
 * Only these keys of an audit row leave the API, each checked on its own; everything else in the row stays inside. The
 * description, the policy, the filer, the uploader and the decider are left out: the claim page shows the first ones,
 * and the actor of the row is the person who filed, uploaded or decided.
 */
export const HISTORY_FIELDS: Allowed = {
  "claim.filed": { amountCents: z.int(), reportedOn: z.iso.date(), channel: codePoints(1, 40), ...incident },
  "claim.decided": { status, decisionNote: codePoints(1, NOTE_LIMIT).nullable(), decidedOn: z.iso.date().nullable() },
  "claim.owner_changed": { ownerId },
  "document.uploaded": { fileName, contentType, sizeBytes },
  // The stage only in the rows of the seed; those the migration of the history wrote hold none.
  "claim.recorded": { status, ownerId, stage },
  "document.recorded": { fileName, contentType, sizeBytes },
  "claim.details_changed": incident,
  "claim.stage_changed": { stage },
  // The library entry it started from; a row from before the library holds none.
  "condition.added": { title, reason, blocking: z.boolean(), status: conditionStatus, ownerId, dueOn, templateId: z.int().min(1).max(LARGEST_ID).nullable() },
  "condition.status_changed": { title, status: conditionStatus, statusNote },
  "condition.details_changed": { title, ownerId, dueOn },
  // Rows of the library belong to no claim, so they never reach a claim's history.
  "template.added": template,
  "template.changed": template,
  "condition.document_linked": link,
  "condition.document_unlinked": link,
  // A note's text never leaves its own route, and its fingerprint stays inside: only the note it corrects is shown.
  "note.added": { correctsId: z.int().min(1).max(LARGEST_ID).nullable() },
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

/** A document of a claim with the name of who uploaded it, for the history file. */
export type DocumentRecord = {
  id: string;
  fileName: string;
  contentType: StoredType;
  sizeBytes: number;
  /** The exact moment of the upload in UTC, with microseconds, such as 2026-12-21T14:05:00.123456Z. */
  createdAt: string;
  /** The uploader's name, or nothing when the row names nobody of the organisation. */
  uploadedBy: string | null;
};

/** Where a batch of documents starts: after the document with this moment and id. */
export type DocumentPosition = { createdAt: string; id: string };

export type HistoryStore = {
  /** Up to `limit` audit rows of one claim of the organisation, newest first, below the id `after`. */
  list(organisationId: number, claimId: number, after: string | null, limit: number): Promise<AuditRow[]>;
  /** Up to `limit` audit rows of one claim of the organisation, oldest first, above the id `after`. */
  listForward(organisationId: number, claimId: number, after: string | null, limit: number): Promise<AuditRow[]>;
  /** Up to `limit` documents of one claim of the organisation, oldest first, after the position `after`. */
  documents(organisationId: number, claimId: number, after: DocumentPosition | null, limit: number): Promise<DocumentRecord[]>;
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

const LIST_FORWARD = `
  SELECT audit_log.id::text AS id, audit_log.action, audit_log.actor_type AS "actorType", audit_log.actor_id AS "actorId",
    audit_log.old_values AS "oldValues", audit_log.new_values AS "newValues", audit_log.occurred_at AS "occurredAt"
  FROM audit_log
  WHERE audit_log.tenant_id = $1 AND audit_log.claim_id = $2 AND ($3::bigint IS NULL OR audit_log.id > $3::bigint)
  ORDER BY audit_log.id ASC
  LIMIT $4
`;

// The moment travels as text with microseconds, so the next batch starts exactly after the last row: a JavaScript date
// keeps only milliseconds and would skip or repeat rows. The uploader is looked up inside the same organisation.
const DOCUMENTS = `
  SELECT documents.id, documents.file_name AS "fileName", documents.content_type AS "contentType", documents.size_bytes AS "sizeBytes",
    to_char(documents.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt", uploaders.name AS "uploadedBy"
  FROM documents
  LEFT JOIN people AS uploaders ON uploaders.tenant_id = documents.tenant_id AND uploaders.id = documents.uploaded_by
  WHERE documents.tenant_id = $1 AND documents.claim_id = $2
    AND ($3::timestamptz IS NULL OR (documents.created_at, documents.id) > ($3::timestamptz, $4::uuid))
  ORDER BY documents.created_at ASC, documents.id ASC
  LIMIT $5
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

const documentRow = z.object({
  id: z.string(),
  fileName: z.string(),
  contentType: z.enum(STORED_TYPES),
  sizeBytes: z.int(),
  createdAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  uploadedBy: z.string().nullable(),
});

/** The history in the database. A row of another shape fails, which answers 503 as any database fault does. */
export function createHistoryStore(query: Query): HistoryStore {
  return {
    async list(organisationId, claimId, after, limit) {
      const { rows } = await query(LIST, [organisationId, claimId, after, limit]);
      return rows.map((row) => auditRow.parse(row));
    },
    async listForward(organisationId, claimId, after, limit) {
      const { rows } = await query(LIST_FORWARD, [organisationId, claimId, after, limit]);
      return rows.map((row) => auditRow.parse(row));
    },
    async documents(organisationId, claimId, after, limit) {
      const { rows } = await query(DOCUMENTS, [organisationId, claimId, after?.createdAt ?? null, after?.id ?? null, limit]);
      return rows.map((row) => documentRow.parse(row));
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

/** The rows as entries, with only the allowed values. */
export const toEntries = (rows: readonly AuditRow[]): HistoryEntry[] => rows.map(entryOf);

/** The people the entries name, as actors or owners, each once, in id order. */
export const personIdsOf = (entries: readonly HistoryEntry[]): number[] =>
  [...new Set(entries.flatMap(peopleIn))].toSorted((first, second) => first - second);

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
  const data = toEntries(shown);
  const ids = personIdsOf(data);
  const people = ids.length === 0 ? [] : await history.names(checked.id, ids);
  const last = shown.at(-1);
  const nextCursor = rows.length > read.limit && last ? encodeHistoryCursor({ claimId: id, id: last.id }) : null;
  return { status: 200, body: { data, people, nextCursor } };
}
