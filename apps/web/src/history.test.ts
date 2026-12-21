import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendHistory,
  arrivedHistory,
  createHistoryDownloader,
  describeEntry,
  type DownloadOutcome,
  downloadHistory,
  downloadMessage,
  historyFileName,
  exactTime,
  finishOlder,
  firstHistory,
  type HistoryEntry,
  type HistoryOutcome,
  type HistoryPage,
  type HistoryState,
  isHistoryPage,
  loadHistory,
  nameOf,
  relativeTime,
  historyWanted,
  shownHistory,
  startOlder,
} from "./history";

const PEOPLE = [
  { id: 1, name: "Jordan Made-up" },
  { id: 3, name: "Avery Made-up" },
  { id: 4, name: "Morgan Made-up" },
];

const entryOf = (fields: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: "12",
  action: "claim.owner_changed",
  occurredAt: "2026-12-21T14:05:00.000Z",
  actor: { kind: "person", id: 1 },
  before: { ownerId: null },
  after: { ownerId: 3 },
  ...fields,
});

const PAGE: HistoryPage = { data: [entryOf()], people: PEOPLE, nextCursor: "made-up-cursor" };

const say = (fields: Partial<HistoryEntry>, people = PEOPLE) => describeEntry(entryOf(fields), nameOf({ people }));

function answering(response: Response) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("isHistoryPage", () => {
  it("takes a right page, with values of any kind inside the entries", () => {
    expect(isHistoryPage(PAGE)).toBe(true);
    expect(isHistoryPage({ data: [entryOf({ actor: { kind: "system" }, before: null, after: { madeUp: [1] } })], people: [], nextCursor: null })).toBe(true);
    expect(isHistoryPage({ data: [entryOf({ actor: { kind: "unknown" } })], people: [], nextCursor: null })).toBe(true);
  });

  it.each([
    ["data that is no list", { ...PAGE, data: {} }],
    ["an entry that is no object", { ...PAGE, data: ["made-up"] }],
    ["an id that is not digits", { ...PAGE, data: [{ ...entryOf(), id: "12a" }] }],
    ["an id that is a number", { ...PAGE, data: [{ ...entryOf(), id: 12 }] }],
    ["an action that is a number", { ...PAGE, data: [{ ...entryOf(), action: 5 }] }],
    ["a moment that is no date", { ...PAGE, data: [{ ...entryOf(), occurredAt: "made-up" }] }],
    ["an actor of an unknown kind", { ...PAGE, data: [{ ...entryOf(), actor: { kind: "robot" } }] }],
    ["a person actor without an id", { ...PAGE, data: [{ ...entryOf(), actor: { kind: "person" } }] }],
    ["a person actor with id 0", { ...PAGE, data: [{ ...entryOf(), actor: { kind: "person", id: 0 } }] }],
    ["values before that are a list", { ...PAGE, data: [{ ...entryOf(), before: [] }] }],
    ["values after that are text", { ...PAGE, data: [{ ...entryOf(), after: "made-up" }] }],
    ["people that are no list", { ...PAGE, people: {} }],
    ["a person with id 0", { ...PAGE, people: [{ id: 0, name: "Made-up" }] }],
    ["a person without a name", { ...PAGE, people: [{ id: 1 }] }],
    ["a next cursor that is a number", { ...PAGE, nextCursor: 5 }],
    ["no next cursor", { data: PAGE.data, people: PAGE.people }],
  ])("refuses %s", (_name, value) => {
    expect(isHistoryPage(value)).toBe(false);
  });
});

describe("loadHistory", () => {
  it("loads the first page, then an older one with its cursor, with the moment each arrived", async () => {
    const fetch = answering(Response.json(PAGE));
    expect(await loadHistory(2, 7, null, new AbortController().signal, () => 500)).toEqual({ kind: "loaded", page: PAGE, at: 500 });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/history");
    answering(Response.json(PAGE));
    const older = answering(Response.json(PAGE));
    await loadHistory(2, 7, "a-b_c", new AbortController().signal);
    expect(older.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/history?cursor=a-b_c");
  });

  it.each([
    [new Response(null, { status: 401 }), "signed-out"],
    // The claim was just loaded, so any 404, the API's own or another, is an API without the history.
    [Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 }), "not-available"],
    [new Response("Not here", { status: 404 }), "not-available"],
    [new Response(null, { status: 500 }), "failed"],
    [Response.json({ data: [{ id: 1 }], people: [], nextCursor: null }), "failed"],
  ])("tells %#", async (response, kind) => {
    answering(response);
    expect((await loadHistory(2, 7, null, new AbortController().signal)).kind).toBe(kind);
  });

  it("fails when the request throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("made-up network failure"))));
    expect(await loadHistory(2, 7, null, new AbortController().signal)).toEqual({ kind: "failed" });
  });
});

describe("describeEntry", () => {
  it("tells a filing, with its detail only when all of it is there", () => {
    const after = { amountCents: 123_456, reportedOn: "2026-12-01", channel: "web" };
    expect(say({ action: "claim.filed", actor: { kind: "person", id: 3 }, before: null, after })).toEqual({ text: "Avery Made-up filed the claim.", detail: "$1,234.56, reported on 2026-12-01 through web." });
    expect(say({ action: "claim.filed", before: null, after: { ...after, channel: 5 } })).toEqual({ text: "Jordan Made-up filed the claim." });
  });

  it("tells a decision, with the note when there is one", () => {
    expect(say({ action: "claim.decided", actor: { kind: "person", id: 4 }, after: { status: "approved", decisionNote: "Made-up quote checks out." } })).toEqual({
      text: "Morgan Made-up approved the claim.",
      detail: "Note: Made-up quote checks out.",
    });
    expect(say({ action: "claim.decided", after: { status: "rejected", decisionNote: null } })).toEqual({ text: "Jordan Made-up rejected the claim." });
    expect(say({ action: "claim.decided", after: { status: "in review", decisionNote: "" } })).toEqual({ text: "Jordan Made-up changed the decision." });
    expect(say({ action: "claim.decided", after: null })).toEqual({ text: "Jordan Made-up changed the decision." });
  });

  it("tells a take from an assignment, a reassignment and an unassignment", () => {
    expect(say({ actor: { kind: "person", id: 3 }, before: { ownerId: null }, after: { ownerId: 3 } }).text).toBe("Avery Made-up took the claim.");
    expect(say({ before: { ownerId: null }, after: { ownerId: 3 } }).text).toBe("Jordan Made-up assigned the claim to Avery Made-up.");
    expect(say({ before: { ownerId: 3 }, after: { ownerId: 4 } }).text).toBe("Jordan Made-up reassigned the claim from Avery Made-up to Morgan Made-up.");
    expect(say({ before: { ownerId: 4 }, after: { ownerId: null } }).text).toBe("Jordan Made-up unassigned Morgan Made-up.");
  });

  it("says only that the owner changed when a value is missing or wrong", () => {
    for (const [before, after] of [
      [null, { ownerId: 3 }],
      [{ ownerId: 3 }, {}],
      [{ ownerId: "3" }, { ownerId: 4 }],
      [{ ownerId: 0 }, { ownerId: 4 }],
      [{ ownerId: null }, { ownerId: null }],
    ]) {
      expect(say({ before, after }).text).toBe("Jordan Made-up changed the owner.");
    }
  });

  it("tells an upload, with a name only when there is one", () => {
    expect(say({ action: "document.uploaded", before: null, after: { fileName: "made-up-quote.pdf", contentType: "application/pdf", sizeBytes: 84_000 } })).toEqual({
      text: "Jordan Made-up uploaded made-up-quote.pdf.",
      detail: "PDF, 82 KB",
    });
    expect(say({ action: "document.uploaded", before: null, after: { contentType: "image/webp" } })).toEqual({ text: "Jordan Made-up uploaded a document." });
  });

  it("tells the state when the history began, by the system", () => {
    const system = { kind: "system" } as const;
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open", ownerId: 4 } })).toEqual({
      text: "System recorded the claim when its history began.",
      detail: "Status open, owner Morgan Made-up.",
    });
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "approved", ownerId: null } }).detail).toBe("Status approved, owner Unassigned.");
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open" } })).toEqual({ text: "System recorded the claim when its history began." });
    expect(say({ action: "document.recorded", actor: system, before: null, after: { fileName: "made-up-roof.webp" } })).toEqual({ text: "System recorded made-up-roof.webp when the history began." });
    expect(say({ action: "document.recorded", actor: system, before: null, after: {} }).text).toBe("System recorded a document when the history began.");
  });

  it("tells the incident facts of a filing after its detail, each only when it is there, in a fixed order", () => {
    const base = { amountCents: 123_456, reportedOn: "2026-12-01", channel: "web" };
    const filed = (facts: Record<string, unknown>) => say({ action: "claim.filed", actor: { kind: "person", id: 3 }, before: null, after: { ...base, ...facts } });
    const line = "$1,234.56, reported on 2026-12-01 through web.";
    expect(filed({ incidentOn: null, incidentPlace: null, cause: null })).toEqual({ text: "Avery Made-up filed the claim.", detail: line });
    expect(filed({ incidentOn: "2026-11-29" }).detail).toBe(`${line} Incident on 2026-11-29.`);
    expect(filed({ incidentPlace: "14 Puddle Lane, Drizzleton" }).detail).toBe(`${line} Place: 14 Puddle Lane, Drizzleton.`);
    expect(filed({ cause: "water_leak" }).detail).toBe(`${line} Cause: Water leak.`);
    expect(filed({ cause: "storm", incidentPlace: "At home", incidentOn: "2026-11-29" }).detail).toBe(
      `${line} Incident on 2026-11-29. Place: At home. Cause: Storm, wind or hail.`,
    );
  });

  it("tells a change of the incident details, one part for each fact that changed", () => {
    const changed = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
      say({ action: "claim.details_changed", actor: { kind: "person", id: 3 }, before, after });
    expect(changed({ incidentOn: "2026-11-28" }, { incidentOn: "2026-11-29" })).toEqual({
      text: "Avery Made-up changed the incident details.",
      detail: "Date of the incident: 2026-11-28 to 2026-11-29.",
    });
    expect(changed({ incidentPlace: "At home" }, { incidentPlace: "Rainport ferry terminal" }).detail).toBe("Place: At home to Rainport ferry terminal.");
    expect(changed({ cause: "storm" }, { cause: "flood" }).detail).toBe("Cause: Storm, wind or hail to Flood.");
    expect(changed({ cause: "flood", incidentOn: null, incidentPlace: "At home" }, { incidentPlace: "Garden hutch at home", cause: "fire", incidentOn: "2026-11-29" }).detail).toBe(
      "Date of the incident: not recorded to 2026-11-29. Place: At home to Garden hutch at home. Cause: Flood to Fire or smoke.",
    );
    expect(changed({ cause: null }, { cause: "lost_luggage" }).detail).toBe("Cause: not recorded to Lost or delayed luggage.");
    expect(changed({ cause: "storm" }, { cause: "hail_storm" }).detail).toBe("Cause: Storm, wind or hail to hail storm.");
    expect(changed({}, {})).toEqual({ text: "Avery Made-up changed the incident details." });
    expect(changed(null, null)).toEqual({ text: "Avery Made-up changed the incident details." });
  });

  it("tells a move of the stage, with the stage it came from", () => {
    const moved = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
      say({ action: "claim.stage_changed", actor: { kind: "person", id: 3 }, before, after });
    expect(moved({ stage: "filed" }, { stage: "gathering_evidence" })).toEqual({ text: "Avery Made-up moved the claim to Gathering evidence.", detail: "From Filed." });
    expect(moved({ stage: "in_review" }, { stage: "decided" })).toEqual({ text: "Avery Made-up moved the claim to Decided.", detail: "From In review." });
    expect(moved({ stage: "decided" }, { stage: "on_hold" })).toEqual({ text: "Avery Made-up moved the claim to On hold.", detail: "From Decided." });
    expect(moved({ stage: "filed" }, {})).toEqual({ text: "Avery Made-up changed the stage." });
    expect(moved(null, { stage: "closed" })).toEqual({ text: "Avery Made-up changed the stage." });
    expect(moved({ stage: 3 }, { stage: "closed" })).toEqual({ text: "Avery Made-up changed the stage." });
  });

  it("tells the stage of the state when the history began, when the row has one", () => {
    const system = { kind: "system" } as const;
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "approved", ownerId: 4, stage: "paying" } }).detail).toBe(
      "Status approved, stage Paying, owner Morgan Made-up.",
    );
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open", ownerId: null } }).detail).toBe("Status open, owner Unassigned.");
  });

  it("tells an action it does not know only by who", () => {
    expect(say({ action: "claim.renamed", before: null, after: null })).toEqual({ text: "Jordan Made-up changed the claim." });
  });

  it("names an unknown author, and a person the page does not name, as Unknown", () => {
    expect(say({ actor: { kind: "unknown" }, before: { ownerId: 3 }, after: { ownerId: 4 } }).text).toBe("Unknown reassigned the claim from Avery Made-up to Morgan Made-up.");
    expect(say({ actor: { kind: "person", id: 9 }, before: { ownerId: 8 }, after: { ownerId: 4 } }).text).toBe("Unknown reassigned the claim from Unknown to Morgan Made-up.");
  });

  it("never shows a key or raw JSON", () => {
    const strange = { ownerId: { nested: "made-up" }, status: { kind: "x" }, decisionNote: ["x"], fileName: { name: "x" } };
    for (const action of ["claim.filed", "claim.decided", "claim.owner_changed", "document.uploaded", "claim.recorded", "document.recorded", "claim.details_changed", "claim.stage_changed", "condition.added", "condition.status_changed", "condition.details_changed", "condition.document_linked", "condition.document_unlinked", "note.added", "made.up"]) {
      const { text, detail = "" } = say({ action, before: { ...strange, cause: { x: 1 }, stage: { x: 1 } }, after: { ...strange, incidentPlace: ["x"], stage: ["x"] } });
      expect(`${text} ${detail}`).not.toMatch(/[{}[\]"]|ownerId|fileName|decisionNote|incidentPlace|cause:/);
    }
  });
});

describe("the sentences of conditions, as the file's", () => {
  const added = { title: "Police report", reason: "Needed for a theft.", blocking: true, status: "open", ownerId: 4, dueOn: "2026-12-28" };

  it("tell an add, blocking and not, with and without an owner and a due date", () => {
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: added })).toEqual({
      text: 'Avery Made-up added the condition "Police report".',
      detail: "Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    });
    expect(say({ action: "condition.added", before: null, after: { ...added, blocking: false, ownerId: null, dueOn: null } })).toEqual({
      text: 'Jordan Made-up added the condition "Police report".',
      detail: "Not blocking. Owner: Unassigned. Due: no due date. Reason: Needed for a theft.",
    });
  });

  it("start the detail of an add from the library with its words, and not one typed by hand or from before the library", () => {
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: { ...added, templateId: 3 } })).toEqual({
      text: 'Avery Made-up added the condition "Police report".',
      detail: "From the library. Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    });
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: { ...added, templateId: null } }).detail).toBe(
      "Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    );
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: added }).detail).toBe("Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.");
  });

  it("tell each move of the status, both kinds of reopening, and a waiver with its note", () => {
    const moved = (from: string, to: string, statusNote: string | null = null) =>
      say({ action: "condition.status_changed", actor: { kind: "person", id: 4 }, before: { title: "Police report", status: from, statusNote: null }, after: { title: "Police report", status: to, statusNote } });
    expect(moved("open", "received")).toEqual({ text: 'Morgan Made-up marked the condition "Police report" as received.' });
    expect(moved("received", "cleared")).toEqual({ text: 'Morgan Made-up cleared the condition "Police report".' });
    expect(moved("received", "open")).toEqual({ text: 'Morgan Made-up sent the condition "Police report" back to open.' });
    expect(moved("cleared", "open")).toEqual({ text: 'Morgan Made-up reopened the condition "Police report".' });
    expect(moved("waived", "open")).toEqual({ text: 'Morgan Made-up reopened the condition "Police report".' });
    expect(moved("open", "waived", "Made-up photos are enough.")).toEqual({ text: 'Morgan Made-up waived the condition "Police report".', detail: "Note: Made-up photos are enough." });
    expect(moved("open", "on_hold")).toEqual({ text: 'Morgan Made-up changed the condition "Police report".' });
  });

  it("tell a change of the owner and the due date, each only when it changed", () => {
    const changed = (before: Record<string, unknown>, after: Record<string, unknown>) =>
      say({ action: "condition.details_changed", actor: { kind: "person", id: 3 }, before: { title: "Police report", ...before }, after: { title: "Police report", ...after } });
    expect(changed({ ownerId: null, dueOn: "2026-12-28" }, { ownerId: 4, dueOn: null })).toEqual({
      text: 'Avery Made-up changed the condition "Police report".',
      detail: "Owner: Unassigned to Morgan Made-up. Due: 2026-12-28 to no due date.",
    });
    expect(changed({ dueOn: null }, { dueOn: "2027-01-04" })).toEqual({ text: 'Avery Made-up changed the condition "Police report".', detail: "Due: no due date to 2027-01-04." });
    expect(changed({}, {})).toEqual({ text: 'Avery Made-up changed the condition "Police report".' });
  });

  it("tell a link of a document and its removal, naming the file and the condition", () => {
    const link = { linkId: 5, title: "Police report", documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf" };
    expect(say({ action: "condition.document_linked", actor: { kind: "person", id: 3 }, before: null, after: link })).toEqual({
      text: 'Avery Made-up linked the document "made-up-quote.pdf" to the condition "Police report".',
    });
    expect(say({ action: "condition.document_unlinked", actor: { kind: "person", id: 3 }, before: null, after: link })).toEqual({
      text: 'Avery Made-up removed the document "made-up-quote.pdf" from the condition "Police report".',
    });
  });

  it("say a document and a condition when the file name or the title is missing", () => {
    expect(say({ action: "condition.document_linked", before: null, after: { linkId: 5, title: "Police report" } }).text).toBe(
      'Jordan Made-up linked a document to the condition "Police report".',
    );
    expect(say({ action: "condition.document_unlinked", before: null, after: { linkId: 5, fileName: "made-up-quote.pdf" } }).text).toBe(
      'Jordan Made-up removed the document "made-up-quote.pdf" from a condition.',
    );
    expect(say({ action: "condition.document_linked", before: null, after: null }).text).toBe("Jordan Made-up linked a document to a condition.");
  });

  it("say a condition when the title is missing", () => {
    expect(say({ action: "condition.added", before: null, after: { blocking: true } }).text).toBe("Jordan Made-up added a condition.");
    expect(say({ action: "condition.status_changed", before: null, after: { status: "cleared" } }).text).toBe("Jordan Made-up cleared a condition.");
    expect(say({ action: "condition.details_changed", before: null, after: null }).text).toBe("Jordan Made-up changed a condition.");
  });
});


describe("the sentences of notes, as the web app's", () => {
  it("tell a note and a correction, never with a detail", () => {
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: null } })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 4 }, before: null, after: { correctsId: 11 } })).toEqual({ text: "Morgan Made-up added a correction of an earlier note." });
  });

  it("say a note when the note it corrects is missing or not a whole number", () => {
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: {} })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: null })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: "11" } })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: 1.5 } })).toEqual({ text: "Avery Made-up added a note." });
  });
});
describe("the times of an entry", () => {
  const at = Date.parse("2026-12-21T14:05:00.000Z");
  const ago = (ms: number) => new Date(at - ms).toISOString();

  it.each([
    [10_000, "just now"],
    [5 * 60_000, "5 minutes ago"],
    [3 * 3_600_000, "3 hours ago"],
    [26 * 3_600_000, "yesterday"],
    [40 * 86_400_000, "last month"],
    [100 * 86_400_000, "3 months ago"],
    [800 * 86_400_000, "2 years ago"],
    [-60_000, "just now"],
  ])("tells %i ms ago as %s", (ms, text) => {
    expect(relativeTime(ago(ms), at)).toBe(text);
  });

  it("gives the exact moment in UTC", () => {
    expect(exactTime("2026-12-21T14:05:00.000Z")).toBe("21 Dec 2026, 14:05 UTC");
    expect(exactTime("2026-12-21T23:30:00.000-05:00")).toBe("22 Dec 2026, 04:30 UTC");
  });
});

describe("the view of the history", () => {
  const loaded = (page: HistoryPage, at: number): HistoryOutcome => ({ kind: "loaded", page, at });
  const FIRST: HistoryPage = { data: [entryOf({ id: "12" }), entryOf({ id: "11" })], people: [PEOPLE[0]!, PEOPLE[2]!], nextCursor: "after-11" };
  const OLDER: HistoryPage = { data: [entryOf({ id: "10" })], people: [PEOPLE[1]!, PEOPLE[0]!], nextCursor: null };

  it("shows a first page, or what stands in its place", () => {
    expect(firstHistory(loaded(FIRST, 100))).toMatchObject({ kind: "loaded", nextCursor: "after-11", refreshing: false, more: "idle" });
    for (const kind of ["signed-out", "not-available", "failed"] as const) expect(firstHistory({ kind })).toEqual({ kind });
  });

  it("adds an older page below, merges the people and keeps each page's own moment", () => {
    // The first page arrives 10 seconds after the change, the older one two hours later.
    const firstAt = Date.parse("2026-12-21T14:05:10.000Z");
    const olderAt = firstAt + 2 * 3_600_000;
    const view = appendHistory(firstHistory(loaded(FIRST, firstAt)), loaded(OLDER, olderAt));
    if (view === "loading" || view.kind !== "loaded") throw new Error("not loaded");
    expect(view.entries.map(({ entry, at }) => [entry.id, at])).toEqual([
      ["12", firstAt],
      ["11", firstAt],
      ["10", olderAt],
    ]);
    expect(view.people.map((person) => person.id)).toEqual([1, 3, 4]);
    expect(view.nextCursor).toBeNull();
    // An entry of the first page still reads its own time after an older page arrived later.
    const [first, , older] = view.entries;
    expect(first && relativeTime(first.entry.occurredAt, first.at)).toBe("just now");
    expect(older && relativeTime(older.entry.occurredAt, older.at)).toBe("2 hours ago");
  });

  it("keeps the entries when an older page fails, and signs out when the session ended", () => {
    const view = firstHistory(loaded(FIRST, 100));
    expect(appendHistory(view, { kind: "failed" })).toMatchObject({ kind: "loaded", more: "failed" });
    expect(appendHistory(view, { kind: "signed-out" })).toEqual({ kind: "signed-out" });
  });

  it("keeps the entries while the first page loads again, and starts no older page then", () => {
    const state = arrivedHistory(undefined, "1 4", "5 0", loaded(FIRST, 100));
    expect(shownHistory(state, "1 4", "6 0")).toMatchObject({ kind: "loaded", refreshing: true });
    expect(startOlder(state, "1 4", "6 0")).toBeUndefined();
    expect(shownHistory(state, "1 5", "5 0")).toBe("loading");
    const failed = arrivedHistory(state, "1 4", "5 0", { kind: "failed" });
    expect(shownHistory(failed, "1 4", "5 1")).toBe("loading");
  });

  it("loads the first page again after a confirmed upload, keeping the entries meanwhile", () => {
    const before = historyWanted(5, 0, 0);
    const after = historyWanted(5, 0, 1);
    expect(after).not.toBe(before);
    const state = arrivedHistory(undefined, "1 4", before, loaded(FIRST, 100));
    expect(shownHistory(state, "1 4", after)).toMatchObject({ kind: "loaded", refreshing: true });
    expect(startOlder(state, "1 4", after)).toBeUndefined();
    expect(shownHistory(arrivedHistory(state, "1 4", after, loaded(FIRST, 200)), "1 4", after)).toMatchObject({ refreshing: false });
  });

  it("asks for an older page once, with the cursor the history ends at", () => {
    const state = arrivedHistory(undefined, "1 4", "5 0", loaded(FIRST, 100));
    const started = startOlder(state, "1 4", "5 0");
    expect(started?.request).toEqual({ key: "1 4", generation: 1, cursor: "after-11" });
    expect(started && shownHistory(started.state, "1 4", "5 0")).toMatchObject({ more: "loading" });
    expect(started && startOlder(started.state, "1 4", "5 0")).toBeUndefined();
  });

  describe("finishOlder", () => {
    const state: HistoryState = arrivedHistory(undefined, "1 4", "5 0", loaded(FIRST, 100));
    const request = { key: "1 4", generation: 1, cursor: "after-11" };

    it("adds the answer of the history that asked for it", () => {
      const next = finishOlder(state, request, loaded(OLDER, 200));
      expect(next.view !== "loading" && next.view.kind === "loaded" && next.view.entries.length).toBe(3);
    });

    it.each([
      ["another key", { ...request, key: "1 5" }],
      ["another generation", { ...request, generation: 2 }],
      ["another cursor", { ...request, cursor: "after-12" }],
    ])("drops the answer of %s", (_name, other) => {
      expect(finishOlder(state, other, loaded(OLDER, 200))).toBe(state);
    });

    it("drops an older page that arrives after the refresh", () => {
      const started = startOlder(state, "1 4", "5 0");
      if (started === undefined) throw new Error("not started");
      const refreshed = arrivedHistory(started.state, "1 4", "6 0", loaded({ ...FIRST, data: [entryOf({ id: "13" }), ...FIRST.data] }, 300));
      const after = finishOlder(refreshed, started.request, loaded(OLDER, 400));
      expect(after).toBe(refreshed);
      expect(after.view !== "loading" && after.view.kind === "loaded" && after.view.entries.map(({ entry }) => entry.id)).toEqual(["13", "12", "11"]);
    });

    it("lets the refresh replace an older page that arrived first", () => {
      const started = startOlder(state, "1 4", "5 0");
      if (started === undefined) throw new Error("not started");
      const withOlder = finishOlder(started.state, started.request, loaded(OLDER, 400));
      expect(withOlder.view !== "loading" && withOlder.view.kind === "loaded" && withOlder.view.entries).toHaveLength(3);
      const refreshed = arrivedHistory(withOlder, "1 4", "6 0", loaded({ ...FIRST, data: [entryOf({ id: "13" }), ...FIRST.data] }, 500));
      expect(shownHistory(refreshed, "1 4", "6 0")).toMatchObject({ refreshing: false, more: "idle" });
      expect(refreshed.view !== "loading" && refreshed.view.kind === "loaded" && refreshed.view.entries.map(({ entry }) => entry.id)).toEqual(["13", "12", "11"]);
    });
  });
});

describe("downloadHistory", () => {
  const LAST = '"File","","","End of history",""\r\n';
  const csv = (text: string, type = "text/csv; charset=utf-8", status = 200) => new Response(text, { status, headers: { "Content-Type": type } });

  it("gives the file exactly as it arrived, with its byte order mark", async () => {
    const text = `\uFEFF"Section","Time (UTC)","Person","Event","Detail"\r\n"Claim","","","Description","Zoë's roof ☔"\r\n${LAST}`;
    const fetch = answering(csv(text));
    const outcome = await downloadHistory(2, 7, new AbortController().signal);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/history/download");
    if (outcome.kind !== "file") throw new Error("no file");
    const bytes = new Uint8Array(await outcome.blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes).toEqual(new TextEncoder().encode(text));
  });

  it.each([
    ["a file without its last row", csv('"Section"\r\n"File","","","Made at",""\r\n'), "failed"],
    ["an empty file", csv(""), "failed"],
    ["JSON", Response.json({ data: [] }), "failed"],
    ["a sign-in that ended", new Response(null, { status: 401 }), "signed-out"],
    ["the API's 404", Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 }), "not-available"],
    ["another 404", new Response("Not here", { status: 404 }), "not-available"],
    ["a server error", csv(LAST, "text/csv", 500), "failed"],
  ])("tells %s", async (_name, response, kind) => {
    answering(response);
    expect((await downloadHistory(2, 7, new AbortController().signal)).kind).toBe(kind);
  });

  it("fails when the request throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("made-up network failure"))));
    expect(await downloadHistory(2, 7, new AbortController().signal)).toEqual({ kind: "failed" });
  });

  it("names the file as the API does, and says what came of a download", () => {
    expect(historyFileName(42, new Date("2026-12-21T23:59:59.000-05:00"))).toBe("claim-42-history-2026-12-22.csv");
    expect(downloadMessage({ kind: "signed-out" })).toBe("Sign in again to download the history.");
    expect(downloadMessage({ kind: "not-available" })).toBe("Downloading the history is not available yet.");
    expect(downloadMessage({ kind: "failed" })).toBe("The history cannot be downloaded right now. Try again.");
    expect(downloadMessage({ kind: "file", blob: new Blob(["x"]) })).toBeUndefined();
  });
});

describe("createHistoryDownloader", () => {
  const FILE = new Blob(["made-up"]);
  function setup() {
    const signals: AbortSignal[] = [];
    const arrivals: ((outcome: DownloadOutcome) => void)[] = [];
    const saved: Blob[] = [];
    const failed: string[] = [];
    const downloader = createHistoryDownloader(
      (signal) => {
        signals.push(signal);
        return new Promise((resolve) => arrivals.push(resolve));
      },
      (blob) => void saved.push(blob),
      (outcome) => void failed.push(outcome.kind),
    );
    const arrive = (outcome: DownloadOutcome = { kind: "file", blob: FILE }) => arrivals.shift()?.(outcome);
    return { downloader, signals, saved, failed, arrive };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("saves a file, one download at a time", async () => {
    const { downloader, saved, arrive, signals } = setup();
    downloader.start();
    expect(downloader.download()).toBe(true);
    expect(downloader.download()).toBe(false);
    arrive();
    await settle();
    expect([saved, signals.length]).toEqual([[FILE], 1]);
    expect(downloader.download()).toBe(true);
  });

  it("starts nothing before the section is there", () => {
    const { downloader, signals } = setup();
    expect([downloader.download(), signals.length]).toEqual([false, 0]);
  });

  it("keeps a file that arrives while the session is checked again, and saves it once the same person is confirmed", async () => {
    const { downloader, saved, arrive } = setup();
    downloader.start();
    downloader.download();
    downloader.hold();
    arrive();
    await settle();
    expect(saved).toEqual([]);
    downloader.release();
    expect(saved).toEqual([FILE]);
  });

  it("drops a held file when the section goes away", async () => {
    const { downloader, saved, arrive } = setup();
    downloader.start();
    downloader.download();
    downloader.hold();
    arrive();
    await settle();
    downloader.stop();
    downloader.release();
    expect(saved).toEqual([]);
  });

  it("cancels the download when the section goes away, and never saves its late answer", async () => {
    const { downloader, saved, failed, arrive, signals } = setup();
    downloader.start();
    downloader.download();
    downloader.stop();
    expect(signals[0]?.aborted).toBe(true);
    arrive();
    await settle();
    expect([saved, failed]).toEqual([[], []]);
  });

  it("says when a download failed, and saves on the next try", async () => {
    const { downloader, saved, failed, arrive } = setup();
    downloader.start();
    downloader.download();
    arrive({ kind: "failed" });
    await settle();
    expect(failed).toEqual(["failed"]);
    expect(downloader.download()).toBe(true);
    arrive();
    await settle();
    expect(saved).toEqual([FILE]);
  });
});
