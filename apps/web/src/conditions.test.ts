import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addCondition,
  CLAIM_DECIDED_FIRST,
  changeCondition,
  changeOf,
  checkCondition,
  type Condition,
  CONDITION_CHANGED,
  CONDITION_MOVES,
  CONDITION_STATUSES,
  conditionMessage,
  conditionResultAfterLoad,
  CONDITIONS_NOT_AVAILABLE,
  CONDITIONS_UNCONFIRMED,
  EVIDENCE_NOT_AVAILABLE,
  conditionStatusColor,
  conditionStatusLabel,
  isCondition,
  isConditionList,
  isLinkedDocument,
  isOverdue,
  LIBRARY_REFUSED,
  linkDocument,
  loadConditions,
  moveCondition,
  movesFor,
  TEMPLATE_TURNED_OFF,
  unlinkDocument,
  waiveNoteError,
} from "./conditions";

const CONDITION: Condition = {
  id: 9,
  claimId: 7,
  title: "Police report",
  reason: "A theft is paid only with the report of the police.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: 4,
  owner: "Morgan Made-up",
  dueOn: "2026-12-28",
  createdBy: "Avery Made-up",
  createdOn: "2026-12-20",
  version: 1,
};

const OWNERS = [{ id: 4, name: "Morgan Made-up", role: "adjuster" }];

const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

const handler = (permission: string) => permission === "conditions.manage";
const adjuster = (permission: string) => permission !== "conditions.waive";
const manager = () => true;
const admin = () => false;

describe("the statuses and their moves", () => {
  it("word and colour each status, and one this app does not know", () => {
    expect(CONDITION_STATUSES.map(conditionStatusLabel)).toEqual(["Open", "Received", "Cleared", "Waived"]);
    expect(CONDITION_STATUSES.map(conditionStatusColor)).toEqual(["amber", "sky", "green", "zinc"]);
    expect([conditionStatusLabel("on_hold"), conditionStatusColor("on_hold")]).toEqual(["On hold", "zinc"]);
  });

  it("are the API's moves, in its order", () => {
    expect(CONDITION_MOVES.map(({ from, to, permission, needsNote }) => [from, to, permission, needsNote])).toEqual([
      ["open", "received", "conditions.manage", false],
      ["received", "open", "conditions.manage", false],
      ["open", "cleared", "conditions.clear", false],
      ["received", "cleared", "conditions.clear", false],
      ["cleared", "open", "conditions.clear", false],
      ["open", "waived", "conditions.waive", true],
      ["received", "waived", "conditions.waive", true],
      ["waived", "open", "conditions.waive", false],
    ]);
  });

  it("give a handler never Clear or Waive, and only a manager Waive and the reopening of a waived one", () => {
    const to = (status: string, allows: (permission: string) => boolean) => movesFor({ status }, allows).map((move) => move.to);
    expect(to("open", handler)).toEqual(["received"]);
    expect(to("received", handler)).toEqual(["open"]);
    expect(to("cleared", handler)).toEqual([]);
    expect(to("open", adjuster)).toEqual(["received", "cleared"]);
    expect(to("waived", adjuster)).toEqual([]);
    expect(to("open", manager)).toEqual(["received", "cleared", "waived"]);
    expect(to("waived", manager)).toEqual(["open"]);
    expect(to("cleared", manager)).toEqual(["open"]);
    expect(to("open", admin)).toEqual([]);
    expect(to("on_hold", manager)).toEqual([]);
  });

  it("call overdue only one that is open or received after its due day", () => {
    expect(isOverdue({ dueOn: "2026-12-20", status: "open" }, "2026-12-21")).toBe(true);
    expect(isOverdue({ dueOn: "2026-12-20", status: "received" }, "2026-12-21")).toBe(true);
    expect(isOverdue({ dueOn: "2026-12-21", status: "open" }, "2026-12-21")).toBe(false);
    expect(isOverdue({ dueOn: "2026-12-20", status: "cleared" }, "2026-12-21")).toBe(false);
    expect(isOverdue({ dueOn: "2026-12-20", status: "waived" }, "2026-12-21")).toBe(false);
    expect(isOverdue({ dueOn: null, status: "open" }, "2026-12-21")).toBe(false);
  });
});

describe("a condition from the API", () => {
  it("is read with every field, nulls included, and a status of a newer API", () => {
    expect(isCondition(CONDITION)).toBe(true);
    expect(isCondition({ ...CONDITION, ownerId: null, owner: null, dueOn: null, createdBy: null, statusNote: "Made up", status: "on_hold" })).toBe(true);
  });

  it.each([
    { id: 0 },
    { id: "9" },
    { claimId: undefined },
    { version: 0 },
    { version: 1.5 },
    { title: null },
    { reason: 3 },
    { blocking: "true" },
    { ownerId: "4" },
    { ownerId: 0 },
    { dueOn: 20261228 },
    { statusNote: [] },
    { createdOn: null },
    { templateId: 0 },
    { templateId: 1.5 },
    { templateId: "3" },
  ])("is refused with %j", (wrong) => {
    expect(isCondition({ ...CONDITION, ...wrong })).toBe(false);
  });

  it("is read with its library entry, none, or without the key from an older API", () => {
    expect(isCondition({ ...CONDITION, templateId: 3 })).toBe(true);
    expect(isCondition({ ...CONDITION, templateId: null })).toBe(true);
    expect(isCondition(CONDITION)).toBe(true);
  });

  it("is read with its linked documents, none, or without the key from an older API", () => {
    const linked = { linkId: 5, documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf", linkedBy: "Avery Made-up", linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 };
    expect(isLinkedDocument(linked)).toBe(true);
    expect(isLinkedDocument({ ...linked, linkedBy: null })).toBe(true);
    for (const wrong of [{ linkId: 0 }, { linkId: "5" }, { documentId: 3 }, { fileName: null }, { linkedBy: 4 }, { linkedOn: undefined }, { uploadedAt: undefined }, { sizeBytes: "2048" }, { sizeBytes: 1.5 }]) {
      expect(isLinkedDocument({ ...linked, ...wrong })).toBe(false);
    }
    expect(isLinkedDocument(null)).toBe(false);
    expect(isCondition({ ...CONDITION, documents: [linked] })).toBe(true);
    expect(isCondition({ ...CONDITION, documents: [] })).toBe(true);
    expect(isCondition({ ...CONDITION, documents: [{ ...linked, linkId: 0 }] })).toBe(false);
    expect(isCondition({ ...CONDITION, documents: linked })).toBe(false);
    expect(isCondition({ ...CONDITION, documents: null })).toBe(false);
  });

  it("comes in a list with the possible owners, both of which must be there", () => {
    expect(isConditionList({ data: [CONDITION], owners: OWNERS })).toBe(true);
    expect(isConditionList({ data: [], owners: [] })).toBe(true);
    expect(isConditionList({ data: [CONDITION] })).toBe(false);
    expect(isConditionList({ data: [{ ...CONDITION, id: "x" }], owners: OWNERS })).toBe(false);
    expect(isConditionList({ data: [CONDITION], owners: [{ id: 4, name: "Morgan Made-up" }] })).toBe(false);
    expect(isConditionList([CONDITION])).toBe(false);
  });
});

describe("the checks before sending", () => {
  const input = { title: " Police report ", reason: "Needed.", blocking: true, ownerId: 4, dueOn: "" };

  it("trims the texts and sends no due day for an empty one", () => {
    expect(checkCondition(input, "2026-12-21")).toEqual({ ok: true, condition: { title: "Police report", reason: "Needed.", blocking: true, ownerId: 4, dueOn: null } });
    expect(checkCondition({ ...input, dueOn: "2026-12-21" }, "2026-12-21")).toMatchObject({ ok: true, condition: { dueOn: "2026-12-21" } });
  });

  it("counts in code points, as the API, and refuses a null character", () => {
    expect(checkCondition({ ...input, title: "🌧".repeat(120) }, "2026-12-21").ok).toBe(true);
    expect(checkCondition({ ...input, title: "🌧".repeat(121) }, "2026-12-21")).toMatchObject({ ok: false, errors: { title: expect.stringContaining("120") } });
    expect(checkCondition({ ...input, reason: "x".repeat(1_001) }, "2026-12-21")).toMatchObject({ ok: false, errors: { reason: expect.any(String) } });
    expect(checkCondition({ ...input, reason: "made\u0000up" }, "2026-12-21")).toMatchObject({ ok: false, errors: { reason: "Remove the null character from this text." } });
  });

  it("refuses an empty title or reason, and a due day in the past, not real or after 2100", () => {
    expect(checkCondition({ ...input, title: "   ", reason: "" }, "2026-12-21")).toEqual({ ok: false, errors: { title: "Enter a title.", reason: "Enter a reason." } });
    for (const dueOn of ["2026-12-20", "2026-02-30", "2101-01-01", "soon"]) {
      expect(checkCondition({ ...input, dueOn }, "2026-12-21")).toMatchObject({ ok: false, errors: { dueOn: expect.any(String) } });
    }
  });

  it("asks a waiver for a note that says why", () => {
    expect(waiveNoteError("")).toBe("Say why the condition is waived.");
    expect(waiveNoteError("  \n ")).toBe("Say why the condition is waived.");
    expect(waiveNoteError("Made-up reason")).toBeUndefined();
    expect(waiveNoteError("x".repeat(1_001))).toEqual(expect.any(String));
  });

  it("sends only the fields of a change that differ from the condition shown", () => {
    expect(changeOf(CONDITION, 4, "2026-12-28")).toEqual({});
    expect(changeOf(CONDITION, 3, "2026-12-28")).toEqual({ ownerId: 3 });
    expect(changeOf(CONDITION, null, "")).toEqual({ ownerId: null, dueOn: null });
    expect(changeOf({ ...CONDITION, dueOn: "2026-12-01" }, 3, "2026-12-01")).toEqual({ ownerId: 3 });
  });
});

describe("loadConditions", () => {
  it("loads the conditions of the claim with the possible owners", async () => {
    const fetch = answering(async () => Response.json({ data: [CONDITION], owners: OWNERS }));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual({ kind: "loaded", conditions: [CONDITION], owners: OWNERS });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/conditions");
  });

  it.each([
    [401, { kind: "signed-out" }],
    [404, { kind: "not-available" }],
    [500, { kind: "failed" }],
  ])("reads an answer of %i", async (status, result) => {
    answering(async () => Response.json(errorOf("made_up", "Made up."), { status }));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual(result);
  });

  it("fails when any condition belongs to another claim", async () => {
    answering(async () => Response.json({ data: [CONDITION, { ...CONDITION, id: CONDITION.id + 1, claimId: 8 }], owners: OWNERS }));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual({ kind: "failed" });
    answering(async () => Response.json({ data: [], owners: OWNERS }));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual({ kind: "loaded", conditions: [], owners: OWNERS });
  });

  it("fails on a body that is no list, and when no answer comes", async () => {
    answering(async () => Response.json({ data: "x" }));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual({ kind: "failed" });
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await loadConditions(2, 7, new AbortController().signal)).toEqual({ kind: "failed" });
  });
});

describe("the writes", () => {
  it("add with exactly the condition, confirmed by a condition of the claim", async () => {
    const fetch = answering(async () => Response.json(CONDITION, { status: 201 }));
    const condition = { title: "Police report", reason: "Needed.", blocking: true, ownerId: null, dueOn: null };
    expect(await addCondition(2, 7, condition)).toEqual({ kind: "changed", condition: CONDITION });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7/conditions", "POST", JSON.stringify(condition)]);
    answering(async () => Response.json({ ...CONDITION, claimId: 8 }, { status: 201 }));
    expect(await addCondition(2, 7, condition)).toEqual({ kind: "unconfirmed" });
  });

  it("add with the library entry only when one is picked, and read what is said about it only then", async () => {
    const condition = { title: "Police report", reason: "Needed.", blocking: true, ownerId: null, dueOn: "2027-01-04" };
    const fetch = answering(async () => Response.json({ ...CONDITION, templateId: 3 }, { status: 201 }));
    expect(await addCondition(2, 7, { ...condition, templateId: 3 })).toMatchObject({ kind: "changed" });
    expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ ...condition, templateId: 3 }));
    const turnedOff = errorOf("unknown_template", "Choose an active condition of your organisation's library.");
    const strict = errorOf("bad_request", "The request is not valid.");
    for (const [status, body, withEntry, without] of [
      [422, turnedOff, { kind: "template-turned-off" }, { kind: "refused", message: "Choose an active condition of your organisation's library." }],
      [400, strict, { kind: "library-refused" }, { kind: "refused", message: "The request is not valid." }],
      [400, errorOf("bad_request", "Enter a title.", "title"), { kind: "refused", message: "Enter a title.", field: "title" }, { kind: "refused", message: "Enter a title.", field: "title" }],
    ] as const) {
      answering(async () => Response.json(body, { status }));
      expect(await addCondition(2, 7, { ...condition, templateId: 3 })).toEqual(withEntry);
      answering(async () => Response.json(body, { status }));
      expect(await addCondition(2, 7, condition)).toEqual(without);
    }
  });

  it("change with the version seen and only the changed fields, confirmed by that condition at a newer version", async () => {
    const changed = { ...CONDITION, ownerId: 3, version: 2 };
    const fetch = answering(async () => Response.json(changed));
    expect(await changeCondition(2, CONDITION, { ownerId: 3 })).toEqual({ kind: "changed", condition: changed });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7/conditions/9", "PATCH", '{"version":1,"ownerId":3}']);
    for (const answer of [{ ...changed, id: 10 }, { ...changed, version: 1 }, { ...changed, claimId: 8 }, { ok: true }]) {
      answering(async () => Response.json(answer));
      expect(await changeCondition(2, CONDITION, { ownerId: 3 })).toEqual({ kind: "unconfirmed" });
    }
  });

  it("move from the status seen, with a note only for a waiver, confirmed by that condition at the status asked for", async () => {
    const moved = { ...CONDITION, status: "received", version: 2 };
    const fetch = answering(async () => Response.json(moved));
    expect(await moveCondition(2, CONDITION, "received")).toEqual({ kind: "changed", condition: moved });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/conditions/9/status");
    expect(fetch.mock.calls[0]?.[1]?.body).toBe('{"status":"received","currentStatus":"open","version":1}');
    answering(async () => Response.json({ ...moved, status: "cleared" }));
    expect(await moveCondition(2, CONDITION, "received")).toEqual({ kind: "unconfirmed" });
    const waiving = answering(async () => Response.json({ ...CONDITION, status: "waived", statusNote: "Made up", version: 2 }));
    expect(await moveCondition(2, CONDITION, "waived", "Made up")).toMatchObject({ kind: "changed" });
    expect(waiving.mock.calls[0]?.[1]?.body).toBe('{"status":"waived","currentStatus":"open","version":1,"note":"Made up"}');
  });

  it.each([
    [409, errorOf("condition_changed", "Made up."), { kind: "condition-changed" }],
    [409, errorOf("already_decided", "Made up."), { kind: "claim-decided" }],
    [422, errorOf("condition_move_not_allowed", "Not this move.", "status"), { kind: "refused", message: "Not this move.", field: "status" }],
    [400, errorOf("bad_request", "Say why.", "note"), { kind: "refused", message: "Say why.", field: "note" }],
    [403, errorOf("not_permitted", "Your role does not allow this."), { kind: "refused", message: "Your role does not allow this." }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [401, errorOf("not_signed_in", "Sign in first."), { kind: "signed-out" }],
    [500, errorOf("failed", "Something went wrong."), { kind: "unconfirmed" }],
  ])("read an answer of %i", async (status, body, result) => {
    for (const send of [() => addCondition(2, 7, { title: "x", reason: "y", blocking: true, ownerId: null, dueOn: null }), () => changeCondition(2, CONDITION, { dueOn: null }), () => moveCondition(2, CONDITION, "cleared")]) {
      answering(async () => Response.json(body, { status }));
      expect(await send()).toEqual(result);
    }
  });

  it("link a document with exactly its id, confirmed by that condition listing it", async () => {
    const documentId = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
    const linked = { ...CONDITION, status: "received", version: 2, documents: [{ linkId: 5, documentId, fileName: "made-up-quote.pdf", linkedBy: "Avery Made-up", linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 }] };
    const fetch = answering(async () => Response.json(linked, { status: 201 }));
    expect(await linkDocument(2, 7, 9, documentId)).toEqual({ kind: "changed", condition: linked });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7/conditions/9/documents", "POST", JSON.stringify({ documentId })]);
    // Already linked: the API answers 200 with the condition as it is.
    answering(async () => Response.json(linked));
    expect(await linkDocument(2, 7, 9, documentId)).toMatchObject({ kind: "changed" });
    for (const answer of [{ ...linked, documents: [] }, { ...linked, id: 10 }, { ...linked, claimId: 8 }, CONDITION]) {
      answering(async () => Response.json(answer, { status: 201 }));
      expect(await linkDocument(2, 7, 9, documentId)).toEqual({ kind: "unconfirmed" });
    }
    answering(async () => Response.json(errorOf("too_many_links", "A condition can have up to 20 linked documents."), { status: 422 }));
    expect(await linkDocument(2, 7, 9, documentId)).toEqual({ kind: "refused", message: "A condition can have up to 20 linked documents." });
    answering(async () => Response.json(errorOf("unknown_document", "Choose a document of this claim.", "documentId"), { status: 422 }));
    expect(await linkDocument(2, 7, 9, documentId)).toEqual({ kind: "refused", message: "Choose a document of this claim.", field: "documentId" });
  });

  it("say the evidence is not available on a 404 of a link or a removal, never that the conditions went", async () => {
    for (const send of [() => linkDocument(2, 7, 9, "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"), () => unlinkDocument(2, 7, 9, 5)]) {
      answering(async () => Response.json(errorOf("not_found", "Not found."), { status: 404 }));
      expect(await send()).toEqual({ kind: "evidence-not-available" });
    }
    expect(conditionMessage({ kind: "evidence-not-available" })).toBe(EVIDENCE_NOT_AVAILABLE);
  });

  it("remove a link with a DELETE and no body, confirmed by that condition without the link", async () => {
    const without = { ...CONDITION, documents: [] };
    const fetch = answering(async () => Response.json(without));
    expect(await unlinkDocument(2, 7, 9, 5)).toEqual({ kind: "changed", condition: without });
    const init = fetch.mock.calls[0]?.[1];
    expect([fetch.mock.calls[0]?.[0], init?.method, init?.body]).toEqual(["/api/v1/organisations/2/claims/7/conditions/9/documents/5", "DELETE", undefined]);
    expect(new Headers(init?.headers).get("content-type")).toBeNull();
    const still = { ...CONDITION, documents: [{ linkId: 5, documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf", linkedBy: null, linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 }] };
    for (const answer of [still, CONDITION, { ...without, id: 10 }, { ...without, claimId: 8 }]) {
      answering(async () => Response.json(answer));
      expect(await unlinkDocument(2, 7, 9, 5)).toEqual({ kind: "unconfirmed" });
    }
    answering(async () => Response.json(errorOf("condition_changed", "Made up."), { status: 409 }));
    expect(await unlinkDocument(2, 7, 9, 5)).toEqual({ kind: "condition-changed" });
    answering(async () => Response.json(errorOf("not_found", "Not found."), { status: 404 }));
    expect(await unlinkDocument(2, 7, 9, 5)).toEqual({ kind: "evidence-not-available" });
  });

  it("are unconfirmed when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await moveCondition(2, CONDITION, "cleared")).toEqual({ kind: "unconfirmed" });
  });
});

describe("what came of a change", () => {
  it("names each result", () => {
    expect(conditionMessage(undefined)).toBeUndefined();
    expect(conditionMessage({ kind: "changed", condition: CONDITION })).toBeUndefined();
    expect(conditionMessage({ kind: "condition-changed" })).toBe(CONDITION_CHANGED);
    expect(CONDITION_CHANGED).toBe("Someone changed this condition first. It now shows as it is.");
    expect(conditionMessage({ kind: "claim-decided" })).toBe(CLAIM_DECIDED_FIRST);
    expect(CLAIM_DECIDED_FIRST).toBe("Someone decided this claim first.");
    expect(conditionMessage({ kind: "refused", message: "Made-up message." })).toBe("Made-up message.");
    expect(conditionMessage({ kind: "not-available" })).toBe(CONDITIONS_NOT_AVAILABLE);
    expect(conditionMessage({ kind: "signed-out" })).toBe("Sign in again to change conditions.");
    expect(conditionMessage({ kind: "unconfirmed" })).toBe(CONDITIONS_UNCONFIRMED);
    expect(conditionMessage({ kind: "template-turned-off" })).toBe(TEMPLATE_TURNED_OFF);
    expect(TEMPLATE_TURNED_OFF).toBe("This library entry was turned off. Pick another, or add the condition without it.");
    expect(conditionMessage({ kind: "library-refused" })).toBe(LIBRARY_REFUSED);
    expect(LIBRARY_REFUSED).toBe("The library is not available right now. You can add this condition without its library link.");
  });

  it("keeps who came first after a load, and a passing failure only until a load that started after the answer", () => {
    expect(conditionResultAfterLoad({ kind: "condition-changed" }, 9, 3)).toEqual({ kind: "condition-changed" });
    expect(conditionResultAfterLoad({ kind: "claim-decided" }, 9, 3)).toEqual({ kind: "claim-decided" });
    expect(conditionResultAfterLoad({ kind: "unconfirmed" }, 2, 3)).toEqual({ kind: "unconfirmed" });
    expect(conditionResultAfterLoad({ kind: "unconfirmed" }, 3, 3)).toBeUndefined();
  });
});
