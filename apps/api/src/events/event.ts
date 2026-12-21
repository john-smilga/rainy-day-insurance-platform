// The event of one committed change, as the trigger of 0018_event_outbox.sql writes it into the outbox and as it travels.
// A thin event: ids and the kind of change, never the changed values. A consumer that needs the values reads the row of
// the history named by `auditId`.

import { z } from "zod";
import { readBigId } from "../big-id.js";
import { LARGEST_ID } from "../organisations.js";

/**
 * The version of the event's shape. Adding a field is not a new version, since older consumers drop fields they do not
 * know. Removing, renaming or changing the meaning of a field is a new version: consumers learn it in one release, and
 * producers switch to it in a later one. A new action of the history needs no new version; a new handler that must see
 * it raises the requirement of `event_consumer_requirement` instead.
 */
export const EVENT_VERSION = 1;

/** The format of an action of the history, as the table checks it. A format, not a list, so an action added later passes. */
const ACTION_FORMAT = /^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$/;

const ENTITY_FORMAT = /^[a-z]+(_[a-z]+)*$/;

const rowId = z.int().min(1).max(LARGEST_ID);

// Ordinary objects, not strict ones: a field added later is dropped by a consumer that does not know it.
export const eventV1 = z.object({
  // The event's own id, on which consumers drop a second delivery.
  id: z.uuid(),
  type: z.string().regex(ACTION_FORMAT),
  version: z.literal(EVENT_VERSION),
  // In UTC, to the microsecond.
  occurredAt: z.iso.datetime(),
  tenantId: rowId,
  // Empty for a change that belongs to no claim, such as one of the library.
  claimId: rowId.nullable(),
  entity: z.object({ type: z.string().regex(ENTITY_FORMAT), id: z.string().min(1).max(100) }),
  // A person has an id; the system, and a writer the database was not told of, have none.
  actor: z
    .object({ type: z.enum(["person", "system", "unknown"]), id: rowId.nullable() })
    .refine((actor) => (actor.type === "person") === (actor.id !== null), { message: "Only a person has an id." }),
  // The row of the history, as decimal text.
  auditId: z.string().refine(readBigId),
  // The request that made the change, empty outside a request. Any id the history takes.
  requestId: z.guid().nullable(),
});

export type EventV1 = z.infer<typeof eventV1>;

/** Whether this is an event of version 1. Fields it does not know do not count against it. */
export function isEventV1(value: unknown): boolean {
  return eventV1.safeParse(value).success;
}
