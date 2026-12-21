// The history of changes. Triggers of the database write it, in the same transaction as each change; see the
// migration 0010_audit_log.sql. The API only says who makes the change and in which request.

import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";

export const AUDIT_ACTIONS = ["claim.filed", "claim.decided", "claim.owner_changed", "document.uploaded", "claim.recorded", "document.recorded"] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const ENTITY_TYPES = ["claim", "document"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

const DOCUMENT_FIELDS = ["fileName", "contentType", "sizeBytes", "uploadedById"] as const;

/**
 * The keys of the values each action keeps, in the API's names. People are named by id, never by email or name. The
 * triggers build exactly these, and a test compares them.
 */
export const AUDIT_FIELDS = {
  "claim.filed": ["policyId", "status", "description", "amountCents", "reportedOn", "channel", "filedById"],
  "claim.decided": ["status", "decisionNote", "decidedOn", "decidedById"],
  "claim.owner_changed": ["ownerId"],
  "document.uploaded": DOCUMENT_FIELDS,
  "claim.recorded": ["status", "decisionNote", "decidedOn", "decidedById", "ownerId"],
  "document.recorded": DOCUMENT_FIELDS,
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
