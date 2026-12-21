// The history of changes. Triggers of the database write it, in the same transaction as each change; see the
// migrations 0010_audit_log.sql, 0011_claim_file.sql, 0012_claim_stages.sql, 0013_claim_conditions.sql,
// 0014_condition_library.sql, 0015_condition_evidence.sql and 0017_claim_notes.sql. 0018_event_outbox.sql turns each row
// into an event, in the same transaction too. The API only says who makes the change and in which request.

import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";

export const AUDIT_ACTIONS = [
  "claim.filed",
  "claim.decided",
  "claim.owner_changed",
  "document.uploaded",
  "claim.recorded",
  "document.recorded",
  "claim.details_changed",
  "claim.stage_changed",
  "condition.added",
  "condition.status_changed",
  "condition.details_changed",
  "template.added",
  "template.changed",
  "condition.document_linked",
  "condition.document_unlinked",
  "note.added",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const ENTITY_TYPES = ["claim", "document", "condition", "template", "note"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

const DOCUMENT_FIELDS = ["fileName", "contentType", "sizeBytes", "uploadedById"] as const;

const INCIDENT_FIELDS = ["incidentOn", "incidentPlace", "cause"] as const;

const TEMPLATE_FIELDS = ["title", "reason", "blocking", "dueInDays", "active"] as const;

const LINK_FIELDS = ["linkId", "title", "documentId", "fileName"] as const;

/**
 * The keys of the values each action keeps, in the API's names. People are named by id, never by email or name. The
 * triggers build exactly these, and a test compares them. A change of the incident facts keeps only the keys that
 * changed, always some of these three; a change of a condition's owner or due day keeps its title and only those of the
 * two that changed; a change of a library entry keeps its title and only the others that changed. A condition added
 * before 0014 has no `templateId`. A link of a document and its removal keep the link's id, the condition's title and
 * the document's id and name. A note keeps the note it corrects and the SHA-256 of its text, never the text itself.
 */
export const AUDIT_FIELDS = {
  "claim.filed": ["policyId", "status", "description", "amountCents", "reportedOn", "channel", "filedById", ...INCIDENT_FIELDS],
  "claim.decided": ["status", "decisionNote", "decidedOn", "decidedById"],
  "claim.owner_changed": ["ownerId"],
  "document.uploaded": DOCUMENT_FIELDS,
  "claim.recorded": ["status", "decisionNote", "decidedOn", "decidedById", "ownerId", "stage"],
  "document.recorded": DOCUMENT_FIELDS,
  "claim.details_changed": INCIDENT_FIELDS,
  "claim.stage_changed": ["stage"],
  "condition.added": ["title", "reason", "blocking", "status", "ownerId", "dueOn", "templateId"],
  "condition.status_changed": ["title", "status", "statusNote"],
  "condition.details_changed": ["title", "ownerId", "dueOn"],
  "template.added": TEMPLATE_FIELDS,
  "template.changed": TEMPLATE_FIELDS,
  "condition.document_linked": LINK_FIELDS,
  "condition.document_unlinked": LINK_FIELDS,
  "note.added": ["correctsId", "bodySha256"],
} as const satisfies Record<AuditAction, readonly string[]>;

/** Who makes a change: a person of the organisation, or the system itself. */
export type AuditActor = { kind: "person"; personId: number } | { kind: "system" };

// Local to the transaction: they end at its commit or rollback, so a pooled connection never carries them on.
const SETTINGS =
  "SELECT set_config('rainy_day.actor_type', $1, true), set_config('rainy_day.actor_id', $2, true), set_config('rainy_day.request_id', $3, true)";

/** Runs `work` in one transaction that first names the actor and the request for the triggers. */
export function audited<T>(transaction: Transaction, actor: AuditActor, requestId: string | undefined, work: (query: Query) => Promise<T>): Promise<T> {
  return transaction(async (query) => {
    await query(SETTINGS, [actor.kind, actor.kind === "person" ? String(actor.personId) : "", requestId ?? ""]);
    return work(query);
  });
}

/** One write statement, with the actor and the request named for the triggers. */
export function auditedWrite(
  transaction: Transaction,
  actor: AuditActor,
  requestId: string | undefined,
  sql: string,
  values: unknown[],
): Promise<{ rows: unknown[] }> {
  return audited(transaction, actor, requestId, (query) => query(sql, values));
}
