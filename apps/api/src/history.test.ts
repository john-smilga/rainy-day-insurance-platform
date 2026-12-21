import { describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS, AUDIT_FIELDS } from "./audit.js";
import type { Claim, ClaimStore } from "./claims.js";
import { SIZE_LIMIT } from "./documents/documents.js";
import {
  answerHistory,
  type AuditRow,
  createHistoryStore,
  decodeHistoryCursor,
  encodeHistoryCursor,
  HISTORY_FIELDS,
  type HistoryStore,
  personIdsOf,
  pickFields,
  readHistoryQuery,
  toEntries,
} from "./history.js";
import type { FindOrganisation, Membership } from "./organisations.js";

/** Jordan (manager) and Quinn (admin) are in organisation 1, Riley (manager) in organisation 2. */
const MEMBERS: Record<string, Membership> = {
  "jordan@example.com": { id: 1, name: "Umbrella & Sons", role: "manager", personId: 1 },
  "riley@example.com": { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];

const CLAIM: Claim = {
  id: 4,
  policyNumber: "RD-00000004",
  product: "pet",
  holderName: "Edda Thunderby",
  description: "The dog ate an umbrella",
  status: "open",
  amountCents: 12_345,
  reportedOn: "2026-07-12",
  channel: "phone",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: null,
  filedById: null,
  owner: null,
  ownerId: null,
  assignedBy: null,
  assignedOn: null,
  incidentOn: null,
  incidentPlace: null,
  cause: null,
  detailsVersion: 1,
  coverLimitCents: null,
  deductibleCents: null,
  assignBy: null,
  decideBy: null,
  stage: "filed",
  openBlockingConditions: 0,
};

const AT = new Date("2026-12-21T14:05:00.000Z");

/** A made-up audit row of claim 4, by Jordan unless said otherwise. */
const rowOf = (id: string, fields: Partial<AuditRow> = {}): AuditRow => ({
  id,
  action: "claim.owner_changed",
  actorType: "person",
  actorId: 1,
  oldValues: { ownerId: null },
  newValues: { ownerId: 3 },
  occurredAt: AT,
  ...fields,
});

const claimsWith = (): ClaimStore => ({
  list: vi.fn(async () => []),
  find: vi.fn(async (tenant: number, id: number) => (tenant === 1 && id === 4 ? CLAIM : undefined)),
  file: vi.fn(async () => undefined),
  decide: vi.fn(async () => undefined),
  owners: vi.fn(async () => []),
  findOwner: vi.fn(async () => undefined),
  take: vi.fn(async () => undefined),
  assign: vi.fn(async () => undefined),
  editDetails: vi.fn(async () => undefined),
  moveStage: vi.fn(async () => undefined),
});

const NAMES: Record<number, string> = { 1: "Jordan Made-up", 3: "Avery Made-up", 4: "Morgan Made-up", 7: "Casey Made-up" };

/** A history store over these rows, newest first, which pages by id as the statement does. */
function historyOf(rows: AuditRow[]) {
  const history = {
    list: vi.fn(async (_tenant: number, _claim: number, after: string | null, limit: number) =>
      rows.filter((row) => after === null || BigInt(row.id) < BigInt(after)).slice(0, limit),
    ),
    listForward: vi.fn(async () => []),
    documents: vi.fn(async () => []),
    names: vi.fn(async (_tenant: number, ids: number[]) => ids.flatMap((id) => (NAMES[id] === undefined ? [] : [{ id, name: NAMES[id] }]))),
  } satisfies HistoryStore;
  return history;
}

const partsWith = (rows: AuditRow[]) => ({ find, claims: claimsWith(), history: historyOf(rows) });

describe("HISTORY_FIELDS", () => {
  it("has every action, each with only keys the audit log keeps for it", () => {
    expect(Object.keys(HISTORY_FIELDS).toSorted()).toEqual([...AUDIT_ACTIONS].toSorted());
    for (const action of AUDIT_ACTIONS) {
      const kept: readonly string[] = AUDIT_FIELDS[action];
      for (const key of Object.keys(HISTORY_FIELDS[action])) expect(kept).toContain(key);
    }
  });

  it("never lets out the description, the policy or the ids of the filer, uploader or decider", () => {
    const keys = Object.values(HISTORY_FIELDS).flatMap((fields) => Object.keys(fields));
    for (const key of ["description", "policyId", "filedById", "uploadedById", "decidedById"]) expect(keys).not.toContain(key);
  });
});

describe("pickFields", () => {
  it("keeps only the allowed keys of the action", () => {
    const filed = { policyId: 9, status: "open", description: "Made-up leak", amountCents: 1_200, reportedOn: "2026-12-01", channel: "web", filedById: 3 };
    expect(pickFields("claim.filed", filed)).toEqual({ amountCents: 1_200, reportedOn: "2026-12-01", channel: "web" });
    expect(pickFields("claim.decided", { status: "approved", decisionNote: null, decidedOn: "2026-12-02", decidedById: 4, madeUp: 1 })).toEqual({
      status: "approved",
      decisionNote: null,
      decidedOn: "2026-12-02",
    });
    expect(pickFields("claim.owner_changed", { ownerId: null })).toEqual({ ownerId: null });
  });

  it("leaves out a value that fails its check", () => {
    expect(pickFields("claim.filed", { amountCents: "12", reportedOn: "2026-12-01", channel: "web" })).toEqual({ reportedOn: "2026-12-01", channel: "web" });
    expect(pickFields("claim.owner_changed", { ownerId: 0 })).toEqual({});
    expect(pickFields("claim.recorded", { status: "closed", ownerId: 3 })).toEqual({ ownerId: 3 });
    for (const size of [0, SIZE_LIMIT + 1]) {
      expect(pickFields("document.uploaded", { fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: size })).toEqual({
        fileName: "made-up.pdf",
        contentType: "application/pdf",
      });
    }
    expect(pickFields("document.uploaded", { fileName: "made-up.pdf", contentType: "text/html", sizeBytes: SIZE_LIMIT })).toEqual({ fileName: "made-up.pdf", sizeBytes: SIZE_LIMIT });
  });

  it("gives nothing for values that are no object, and for an action it does not know", () => {
    for (const values of [null, undefined, "made-up", 5, [{ ownerId: 3 }]]) expect(pickFields("claim.owner_changed", values)).toBeNull();
    expect(pickFields("claim.renamed", { ownerId: 3 })).toBeNull();
  });

  it("counts a note and a file name in code points, up to their limits", () => {
    const note = "☔".repeat(1_000);
    expect(pickFields("claim.decided", { decisionNote: note })).toEqual({ decisionNote: note });
    expect(pickFields("claim.decided", { decisionNote: `${note}☔` })).toEqual({});
    const name = "🌧".repeat(200);
    expect(pickFields("document.recorded", { fileName: name })).toEqual({ fileName: name });
    expect(pickFields("document.recorded", { fileName: `${name}🌧` })).toEqual({});
    expect(pickFields("document.recorded", { fileName: "x".repeat(200) })).toEqual({ fileName: "x".repeat(200) });
    expect(pickFields("document.recorded", { fileName: "x".repeat(201) })).toEqual({});
  });

  it("lets out the incident facts of a filing and of a change of them, and nothing else of the change", () => {
    expect(Object.keys(HISTORY_FIELDS["claim.filed"])).toEqual(["amountCents", "reportedOn", "channel", "incidentOn", "incidentPlace", "cause"]);
    expect(Object.keys(HISTORY_FIELDS["claim.details_changed"])).toEqual(["incidentOn", "incidentPlace", "cause"]);
    const facts = { incidentOn: "2026-11-30", incidentPlace: "Rainport ferry terminal", cause: "travel_disruption" };
    expect(pickFields("claim.filed", { amountCents: 1_200, reportedOn: "2026-12-01", channel: "web", ...facts, filedById: 3 })).toEqual({
      amountCents: 1_200,
      reportedOn: "2026-12-01",
      channel: "web",
      ...facts,
    });
    expect(pickFields("claim.details_changed", { cause: "flood", detailsVersion: 2, assignBy: "2026-12-02" })).toEqual({ cause: "flood" });
  });

  it("lets out only the stage of a move, and of the state when the history began", () => {
    expect(Object.keys(HISTORY_FIELDS["claim.stage_changed"])).toEqual(["stage"]);
    expect(Object.keys(HISTORY_FIELDS["claim.recorded"])).toEqual(["status", "ownerId", "stage"]);
    expect(pickFields("claim.stage_changed", { stage: "in_review", status: "open" })).toEqual({ stage: "in_review" });
    expect(pickFields("claim.recorded", { status: "open", ownerId: 3, stage: "gathering_evidence" })).toEqual({ status: "open", ownerId: 3, stage: "gathering_evidence" });
    // The rows of 0010 hold no stage.
    expect(pickFields("claim.recorded", { status: "open", ownerId: 3 })).toEqual({ status: "open", ownerId: 3 });
  });

  it("keeps a stage of the right form even when it is not known yet, and drops any other", () => {
    for (const stage of ["in_review", "on_hold"]) expect(pickFields("claim.stage_changed", { stage })).toEqual({ stage });
    for (const stage of ["In review", "../x", "in review", "_x", "x".repeat(41), null, 7]) expect(pickFields("claim.stage_changed", { stage })).toEqual({});
  });

  it("keeps a place of 200 code points and drops 201, keeps null, and keeps a cause of the right form even when it is not known yet", () => {
    const place = "🌧".repeat(200);
    expect(pickFields("claim.details_changed", { incidentPlace: place })).toEqual({ incidentPlace: place });
    expect(pickFields("claim.details_changed", { incidentPlace: `${place}🌧` })).toEqual({});
    expect(pickFields("claim.details_changed", { incidentPlace: "" })).toEqual({});
    expect(pickFields("claim.filed", { incidentOn: null, incidentPlace: null, cause: null })).toEqual({ incidentOn: null, incidentPlace: null, cause: null });
    for (const cause of ["water_leak", "hail_storm"]) expect(pickFields("claim.details_changed", { cause })).toEqual({ cause });
    for (const cause of ["Hail", "../x", "hail storm", "_hail", "x".repeat(41), 7]) expect(pickFields("claim.details_changed", { cause })).toEqual({});
    expect(pickFields("claim.details_changed", { incidentOn: "2026-02-30" })).toEqual({});
  });

  it("reads the keys of the three actions of conditions, and only those", () => {
    expect(Object.keys(HISTORY_FIELDS["condition.added"])).toEqual(["title", "reason", "blocking", "status", "ownerId", "dueOn", "templateId"]);
    expect(Object.keys(HISTORY_FIELDS["condition.status_changed"])).toEqual(["title", "status", "statusNote"]);
    expect(Object.keys(HISTORY_FIELDS["condition.details_changed"])).toEqual(["title", "ownerId", "dueOn"]);
    const added = { title: "Police report", reason: "Made up", blocking: true, status: "open", ownerId: null, dueOn: "2026-12-28" };
    expect(pickFields("condition.added", { ...added, version: 1, createdBy: 3 })).toEqual(added);
    expect(pickFields("condition.status_changed", { title: "Police report", status: "waived", statusNote: "Made up", ownerId: 3 })).toEqual({
      title: "Police report",
      status: "waived",
      statusNote: "Made up",
    });
  });

  it("reads the library entry of an added condition, and a row from before the library without it", () => {
    const added = { title: "Police report", reason: "Made up", blocking: true, status: "open", ownerId: null, dueOn: null };
    expect(pickFields("condition.added", { ...added, templateId: 3 })).toEqual({ ...added, templateId: 3 });
    expect(pickFields("condition.added", { ...added, templateId: null })).toEqual({ ...added, templateId: null });
    expect(pickFields("condition.added", added)).toEqual(added);
    for (const templateId of [0, 1.5, "3", 2_147_483_648]) expect(pickFields("condition.added", { ...added, templateId })).toEqual(added);
  });

  it("reads the keys of the library's actions, which never reach a claim but are typed all the same", () => {
    const entry = { title: "Police report", reason: "Made up", blocking: true, dueInDays: 14, active: false };
    expect(pickFields("template.added", { ...entry, version: 1 })).toEqual(entry);
    expect(pickFields("template.changed", { title: "Police report", dueInDays: null })).toEqual({ title: "Police report", dueInDays: null });
    expect(pickFields("template.changed", { dueInDays: 366, active: "yes" })).toEqual({});
  });

  it("reads the keys of a link of a document and its removal, and only those, each checked", () => {
    const link = { linkId: 5, title: "Police report", documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf" };
    for (const action of ["condition.document_linked", "condition.document_unlinked"] as const) {
      expect(Object.keys(HISTORY_FIELDS[action])).toEqual(["linkId", "title", "documentId", "fileName"]);
      expect(pickFields(action, { ...link, uploadedById: 3 })).toEqual(link);
      expect(pickFields(action, { linkId: 0, title: "", documentId: "made-up", fileName: "x".repeat(201) })).toEqual({});
    }
  });

  it("reads only the note a note corrects, never the hash of its text", () => {
    const sha = "a".repeat(64);
    expect(Object.keys(HISTORY_FIELDS["note.added"])).toEqual(["correctsId"]);
    expect(pickFields("note.added", { correctsId: null, bodySha256: sha })).toEqual({ correctsId: null });
    expect(pickFields("note.added", { correctsId: 11, bodySha256: sha, body: "Made-up note." })).toEqual({ correctsId: 11 });
    for (const correctsId of [0, 1.5, "11", 2_147_483_648]) expect(pickFields("note.added", { correctsId, bodySha256: sha })).toEqual({});
  });

  it("keeps a status of a condition of the right form even when it is not known yet, and drops any other, and a title past 120", () => {
    for (const status of ["cleared", "on_hold"]) expect(pickFields("condition.status_changed", { status })).toEqual({ status });
    for (const status of ["Cleared", "on hold", "_x", "x".repeat(41), null, 7]) expect(pickFields("condition.status_changed", { status })).toEqual({});
    const title = "🌧".repeat(120);
    expect(pickFields("condition.details_changed", { title })).toEqual({ title });
    expect(pickFields("condition.details_changed", { title: `${title}🌧` })).toEqual({});
    expect(pickFields("condition.details_changed", { title: "" })).toEqual({});
    expect(pickFields("condition.status_changed", { statusNote: null })).toEqual({ statusNote: null });
    expect(pickFields("condition.status_changed", { statusNote: "x".repeat(1_001) })).toEqual({});
    expect(pickFields("condition.added", { blocking: "yes", dueOn: "2026-02-30", reason: "" })).toEqual({});
  });
});

describe("the query and the cursor", () => {
  const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  it("comes back as it was", () => {
    const text = encodeHistoryCursor({ claimId: 4, id: "9223372036854775807" });
    expect(decodeHistoryCursor(text)).toEqual({ claimId: 4, id: "9223372036854775807" });
    expect(readHistoryQuery({ cursor: text, limit: "5" }, 4)).toEqual({ ok: true, after: "9223372036854775807", limit: 5 });
  });

  it("gives 20 from the start, and drops a field it does not know", () => {
    expect(readHistoryQuery({}, 4)).toEqual({ ok: true, after: null, limit: 20 });
    expect(readHistoryQuery({ madeUp: "1", limit: "50" }, 4)).toEqual({ ok: true, after: null, limit: 50 });
  });

  it.each(["0", "51", "1.5", "-1"])("refuses the limit %s, naming it", (limit) => {
    const read = readHistoryQuery({ limit }, 4);
    expect(read.ok === false && read.answer).toMatchObject({ status: 400, body: { error: { code: "bad_request", field: "limit" } } });
  });

  it.each([
    ["of another claim", encodeHistoryCursor({ claimId: 5, id: "10" })],
    ["of 20 digits", cursor({ c: 4, i: "12345678901234567890" })],
    ["above the bigint range", cursor({ c: 4, i: "9223372036854775808" })],
    ["with an id of zero", cursor({ c: 4, i: "0" })],
    ["with an id as a number", cursor({ c: 4, i: 10 })],
    ["with an id that is not digits", cursor({ c: 4, i: "12a" })],
    ["with an id that is a word", cursor({ c: 4, i: "made-up" })],
    ["that is not base64url", "not a cursor!"],
    ["that is not JSON", Buffer.from("made-up").toString("base64url")],
    ["that is empty", ""],
  ])("refuses a cursor %s, naming it", (_name, text) => {
    const read = readHistoryQuery({ cursor: text }, 4);
    expect(read.ok === false && read.answer).toMatchObject({ status: 400, body: { error: { code: "bad_request", field: "cursor" } } });
  });
});

describe("answerHistory", () => {
  const ROWS = [
    rowOf("101", { action: "claim.decided", actorId: 4, oldValues: { status: "open", decisionNote: null, decidedOn: null, decidedById: null }, newValues: { status: "approved", decisionNote: "Made-up note", decidedOn: "2026-12-21", decidedById: 4 } }),
    rowOf("100", { oldValues: { ownerId: 3 }, newValues: { ownerId: 4 } }),
    rowOf("99", { action: "claim.recorded", actorType: "system", actorId: null, oldValues: null, newValues: { status: "open", decisionNote: null, decidedOn: null, decidedById: null, ownerId: 7 } }),
  ];

  it("checks the organisation first, and reads nothing for another one or one without the person", async () => {
    for (const [email, organisation] of [
      ["riley@example.com", "1"],
      ["jordan@example.com", "2"],
      ["nobody@example.com", "1"],
    ] as const) {
      const parts = partsWith(ROWS);
      const answer = await answerHistory(email, organisation, "4", { limit: "0" }, parts);
      expect(answer.status).toBe(email === "nobody@example.com" ? 403 : 404);
      expect([parts.claims.find, parts.history.list, parts.history.names].map((method) => vi.mocked(method).mock.calls.length)).toEqual([0, 0, 0]);
    }
  });

  it("answers 404 for a claim id that is not one, before the query", async () => {
    const parts = partsWith(ROWS);
    expect((await answerHistory("jordan@example.com", "1", "four", { limit: "0" }, parts)).status).toBe(404);
    expect(parts.claims.find).not.toHaveBeenCalled();
  });

  it("answers 400 for a wrong query before looking for the claim", async () => {
    const parts = partsWith(ROWS);
    const answer = await answerHistory("jordan@example.com", "1", "4", { limit: "51" }, parts);
    expect(answer).toMatchObject({ status: 400, body: { error: { field: "limit" } } });
    expect(parts.claims.find).not.toHaveBeenCalled();
  });

  it("answers 404 for a claim the organisation does not have, and reads no history", async () => {
    const parts = partsWith(ROWS);
    expect(await answerHistory("jordan@example.com", "1", "5", {}, parts)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(parts.claims.find).toHaveBeenCalledWith(1, 5);
    expect(parts.history.list).not.toHaveBeenCalled();
  });

  it("reads the organisation and claim of the address, one row more than asked", async () => {
    const parts = partsWith(ROWS);
    await answerHistory("jordan@example.com", "1", "4", { limit: "2" }, parts);
    expect(parts.history.list).toHaveBeenCalledWith(1, 4, null, 3);
  });

  it("gives the entries newest first, with only the allowed values, the actors and the names of the people", async () => {
    const answer = await answerHistory("jordan@example.com", "1", "4", {}, partsWith(ROWS));
    expect(answer).toEqual({
      status: 200,
      body: {
        data: [
          {
            id: "101",
            action: "claim.decided",
            occurredAt: "2026-12-21T14:05:00.000Z",
            actor: { kind: "person", id: 4 },
            before: { status: "open", decisionNote: null, decidedOn: null },
            after: { status: "approved", decisionNote: "Made-up note", decidedOn: "2026-12-21" },
          },
          { id: "100", action: "claim.owner_changed", occurredAt: "2026-12-21T14:05:00.000Z", actor: { kind: "person", id: 1 }, before: { ownerId: 3 }, after: { ownerId: 4 } },
          { id: "99", action: "claim.recorded", occurredAt: "2026-12-21T14:05:00.000Z", actor: { kind: "system" }, before: null, after: { status: "open", ownerId: 7 } },
        ],
        people: [
          { id: 1, name: "Jordan Made-up" },
          { id: 3, name: "Avery Made-up" },
          { id: 4, name: "Morgan Made-up" },
          { id: 7, name: "Casey Made-up" },
        ],
        nextCursor: null,
      },
    });
  });

  it("pages across a change in the number of digits, with the next page starting at the row cut off", async () => {
    const parts = partsWith(ROWS);
    const first = await answerHistory("jordan@example.com", "1", "4", { limit: "2" }, parts);
    if (first.status !== 200 || !("data" in first.body)) throw new Error("no page");
    expect(first.body.data.map((entry) => entry.id)).toEqual(["101", "100"]);
    // Casey is named only in the row cut off, so not on this page.
    expect(first.body.people.map((person) => person.id)).toEqual([1, 3, 4]);
    const cursor = first.body.nextCursor;
    expect(cursor).not.toBeNull();
    const second = await answerHistory("jordan@example.com", "1", "4", { limit: "2", cursor }, parts);
    expect(parts.history.list).toHaveBeenLastCalledWith(1, 4, "100", 3);
    expect(second).toMatchObject({ status: 200, body: { data: [{ id: "99" }], nextCursor: null } });
  });

  it("gives no next page when the last page is exactly full", async () => {
    const answer = await answerHistory("jordan@example.com", "1", "4", { limit: "3" }, partsWith(ROWS));
    expect(answer).toMatchObject({ status: 200, body: { nextCursor: null } });
  });

  it("names nobody for an unknown author, and asks for each name once", async () => {
    const parts = partsWith([
      rowOf("12", { actorType: "unknown", actorId: null, oldValues: { ownerId: 3 }, newValues: { ownerId: 1 } }),
      rowOf("11", { oldValues: { ownerId: null }, newValues: { ownerId: 3 } }),
    ]);
    const answer = await answerHistory("jordan@example.com", "1", "4", {}, parts);
    expect(answer).toMatchObject({ status: 200, body: { data: [{ actor: { kind: "unknown" } }, { actor: { kind: "person", id: 1 } }] } });
    expect(parts.history.names).toHaveBeenCalledTimes(1);
    expect(parts.history.names).toHaveBeenCalledWith(1, [1, 3]);
  });

  it("asks for no names when the page names nobody, and gives nothing of an action it does not know", async () => {
    const parts = partsWith([rowOf("8", { action: "claim.renamed", actorType: "system", actorId: null, oldValues: { title: "a" }, newValues: { title: "b" } })]);
    const answer = await answerHistory("jordan@example.com", "1", "4", {}, parts);
    expect(answer).toMatchObject({ status: 200, body: { data: [{ id: "8", action: "claim.renamed", actor: { kind: "system" }, before: null, after: null }], people: [] } });
    expect(parts.history.names).not.toHaveBeenCalled();
  });

  it("gives an empty page for a claim without history", async () => {
    expect(await answerHistory("jordan@example.com", "1", "4", {}, partsWith([]))).toEqual({ status: 200, body: { data: [], people: [], nextCursor: null } });
  });
});

describe("toEntries and personIdsOf", () => {
  it("give the entries and the people answerHistory gives", async () => {
    const rows = [
      rowOf("12", { actorType: "unknown", actorId: null, oldValues: { ownerId: 7 }, newValues: { ownerId: 4 } }),
      rowOf("11", { action: "claim.filed", actorId: 3, oldValues: null, newValues: { amountCents: 100, reportedOn: "2026-12-01", channel: "web", filedById: 3 } }),
      rowOf("10", { oldValues: { ownerId: null }, newValues: { ownerId: 3 } }),
    ];
    const answer = await answerHistory("jordan@example.com", "1", "4", {}, partsWith(rows));
    if (answer.status !== 200 || !("data" in answer.body)) throw new Error("no page");
    expect(toEntries(rows)).toEqual(answer.body.data);
    expect(personIdsOf(toEntries(rows))).toEqual(answer.body.people.map((person) => person.id));
    expect(personIdsOf(toEntries(rows))).toEqual([1, 3, 4, 7]);
  });

  it("names nobody for entries without people", () => {
    expect(personIdsOf(toEntries([rowOf("1", { actorType: "system", actorId: null, oldValues: null, newValues: null })]))).toEqual([]);
  });
});

describe("createHistoryStore", () => {
  function recording(rows: unknown[]) {
    const asked: { sql: string; values: unknown[] | undefined }[] = [];
    const store = createHistoryStore(async (sql, values) => {
      asked.push({ sql, values });
      return { rows };
    });
    return { store, asked };
  }

  it("reads the rows of one claim of one organisation, newest first by the id column", async () => {
    const row = { id: "100", action: "claim.owner_changed", actorType: "person", actorId: 1, oldValues: null, newValues: { ownerId: 3 }, occurredAt: AT };
    const { store, asked } = recording([row]);
    expect(await store.list(2, 4, "101", 21)).toEqual([row]);
    expect(asked[0]?.values).toEqual([2, 4, "101", 21]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("audit_log.tenant_id = $1 AND audit_log.claim_id = $2");
    expect(sql).toContain("ORDER BY audit_log.id DESC");
    expect(sql).not.toMatch(/ORDER BY id\b/);
    expect(sql).not.toContain("request_id");
  });

  it("fails on a row of another shape", async () => {
    await expect(recording([{ id: "1", action: "claim.filed", actorType: "robot", actorId: null, oldValues: null, newValues: {}, occurredAt: AT }]).store.list(2, 4, null, 21)).rejects.toThrow();
    await expect(recording([{ id: 1, action: "claim.filed", actorType: "system", actorId: null, oldValues: null, newValues: {}, occurredAt: AT }]).store.list(2, 4, null, 21)).rejects.toThrow();
  });

  it("reads the rows of one claim of one organisation forward, oldest first by the id column", async () => {
    const row = { id: "100", action: "claim.owner_changed", actorType: "person", actorId: 1, oldValues: null, newValues: { ownerId: 3 }, occurredAt: AT };
    const { store, asked } = recording([row]);
    expect(await store.listForward(2, 4, "99", 500)).toEqual([row]);
    expect(asked[0]?.values).toEqual([2, 4, "99", 500]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("audit_log.tenant_id = $1 AND audit_log.claim_id = $2");
    expect(sql).toContain("audit_log.id > $3::bigint");
    expect(sql).toContain("ORDER BY audit_log.id ASC");
    expect(sql).not.toContain("request_id");
    await expect(recording([{ ...row, actorType: "robot" }]).store.listForward(2, 4, null, 500)).rejects.toThrow();
  });

  it("reads the documents of one claim of one organisation, oldest first, after the exact moment and id", async () => {
    const row = { id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 900, createdAt: "2026-12-21T14:05:00.123456Z", uploadedBy: "Avery Made-up" };
    const { store, asked } = recording([row]);
    expect(await store.documents(2, 4, null, 500)).toEqual([row]);
    expect(asked[0]?.values).toEqual([2, 4, null, null, 500]);
    await store.documents(2, 4, { createdAt: "2026-12-21T14:05:00.123456Z", id: row.id }, 500);
    expect(asked[1]?.values).toEqual([2, 4, "2026-12-21T14:05:00.123456Z", row.id, 500]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("documents.tenant_id = $1 AND documents.claim_id = $2");
    expect(sql).toContain("uploaders.tenant_id = documents.tenant_id AND uploaders.id = documents.uploaded_by");
    expect(sql).toContain("(documents.created_at, documents.id) > ($3::timestamptz, $4::uuid)");
    expect(sql).toContain("ORDER BY documents.created_at ASC, documents.id ASC");
    expect(sql).toContain("HH24:MI:SS.US");
    expect(sql).not.toContain("email");
    expect(await recording([{ ...row, uploadedBy: null }]).store.documents(2, 4, null, 500)).toEqual([{ ...row, uploadedBy: null }]);
  });

  it.each([
    ["a moment in milliseconds", { createdAt: "2026-12-21T14:05:00.123Z" }],
    ["a type that is not stored", { contentType: "text/html" }],
    ["a size as text", { sizeBytes: "900" }],
  ])("fails on a document row with %s", async (_name, fields) => {
    const row = { id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 900, createdAt: "2026-12-21T14:05:00.123456Z", uploadedBy: null };
    await expect(recording([{ ...row, ...fields }]).store.documents(2, 4, null, 500)).rejects.toThrow();
  });

  it("reads names only inside the organisation, and asks nothing without ids", async () => {
    const { store, asked } = recording([{ id: 1, name: "Jordan Made-up" }]);
    expect(await store.names(2, [])).toEqual([]);
    expect(asked).toHaveLength(0);
    expect(await store.names(2, [1])).toEqual([{ id: 1, name: "Jordan Made-up" }]);
    expect(asked[0]?.values).toEqual([2, [1]]);
    expect(asked[0]?.sql).toContain("WHERE tenant_id = $1 AND id = ANY($2::int[])");
    expect(asked[0]?.sql).not.toContain("email");
  });
});
