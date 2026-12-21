import { describe, expect, it } from "vitest";
import { EVENT_VERSION, eventV1, isEventV1 } from "./event.js";

/** A made-up event, as the trigger writes it. */
const EVENT = {
  id: "5f0c2b1e-8d3a-4c6b-9e7f-1a2b3c4d5e6f",
  type: "condition.status_changed",
  version: 1,
  occurredAt: "2026-12-21T10:15:30.123456Z",
  tenantId: 1,
  claimId: 42,
  entity: { type: "condition", id: "17" },
  actor: { type: "person", id: 3 },
  auditId: "1234",
  requestId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4",
};

describe("an event of version 1", () => {
  it("is version 1", () => {
    expect(EVENT_VERSION).toBe(1);
  });

  it("takes a whole event as it is", () => {
    expect(eventV1.parse(EVENT)).toEqual(EVENT);
    expect(isEventV1(EVENT)).toBe(true);
  });

  it("drops a field it does not know, at the top and inside the entity and the actor", () => {
    const later = { ...EVENT, madeUp: 1, entity: { ...EVENT.entity, madeUp: 2 }, actor: { ...EVENT.actor, madeUp: 3 } };
    expect(eventV1.parse(later)).toEqual(EVENT);
    expect(isEventV1(later)).toBe(true);
  });

  it("takes a made-up action added later, as its format is all that is checked", () => {
    expect(isEventV1({ ...EVENT, type: "payment.made_up_sent" })).toBe(true);
  });

  it("takes a change of no claim, by the system, outside a request, and the largest id of the history", () => {
    const library = { ...EVENT, type: "template.added", claimId: null, entity: { type: "template", id: "3" }, actor: { type: "system", id: null }, requestId: null };
    expect(isEventV1(library)).toBe(true);
    expect(isEventV1({ ...EVENT, actor: { type: "unknown", id: null }, auditId: "9223372036854775807" })).toBe(true);
  });

  it.each([
    ["an id of the history as a number", { auditId: 1234 }],
    ["an id of the history above the largest bigint", { auditId: "9223372036854775808" }],
    ["an id of the history with a leading zero", { auditId: "01234" }],
    ["a type with capitals and a space", { type: "Condition Added" }],
    ["a type without its kind", { type: "condition" }],
    ["version 2", { version: 2 }],
    ["version 0", { version: 0 }],
    ["an id that is not a uuid", { id: "made-up" }],
    ["a claim id of 0", { claimId: 0 }],
    ["an organisation of 0", { tenantId: 0 }],
    ["a moment with an offset", { occurredAt: "2026-12-21T11:15:30.123456+01:00" }],
    ["a moment that is no moment", { occurredAt: "yesterday" }],
    ["an empty entity id", { entity: { type: "condition", id: "" } }],
    ["an entity type with capitals", { entity: { type: "Condition", id: "17" } }],
    ["a person without an id", { actor: { type: "person", id: null } }],
    ["the system with an id", { actor: { type: "system", id: 3 } }],
    ["an actor of another kind", { actor: { type: "robot", id: null } }],
    ["a request id that is no id", { requestId: "made-up" }],
  ])("refuses %s", (_name, change) => {
    expect(isEventV1({ ...EVENT, ...change })).toBe(false);
  });

  it.each(["id", "type", "version", "occurredAt", "tenantId", "claimId", "entity", "actor", "auditId", "requestId"])("refuses an event without %s", (key) => {
    const missing: Record<string, unknown> = { ...EVENT };
    delete missing[key];
    expect(isEventV1(missing)).toBe(false);
  });

  it("refuses what is no object", () => {
    for (const value of [null, "event", 1, []]) expect(isEventV1(value)).toBe(false);
  });
});
