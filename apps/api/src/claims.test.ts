import { describe, expect, it, vi } from "vitest";
import {
  type Answer,
  answerClaim,
  answerClaimList,
  answerDecision,
  answerFiling,
  answerIncidentFiling,
  CAUSES,
  type Claim,
  type ClaimPage,
  type ClaimStore,
  createClaimStore,
  type Decision,
  decodeCursor,
  encodeCursor,
  isRefusal,
  type ListRequest,
  readDecision,
  readIncidentClaim,
  readListQuery,
  readNewClaim,
} from "./claims.js";
import type { AuditActor } from "./audit.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import type { FindOrganisation, Membership } from "./organisations.js";

const PUDDLE = { id: 2, name: "Puddle Mutual" };

/** The made-up people of organisation 2, one of each role. Nobody else is in any organisation. */
const MEMBERS: Record<string, Membership> = {
  "riley@example.com": { ...PUDDLE, role: "manager", personId: 2 },
  "taylor@example.com": { ...PUDDLE, role: "handler", personId: 6 },
  "casey@example.com": { ...PUDDLE, role: "adjuster", personId: 7 },
  "drew@example.com": { ...PUDDLE, role: "admin", personId: 8 },
};

const find: FindOrganisation = async (email) => MEMBERS[email];

const claimOf = (id: number, reportedOn: string, status: Claim["status"] = "open"): Claim => ({
  id,
  policyNumber: `RD-${String(id).padStart(8, "0")}`,
  product: "home",
  holderName: "Ada Rainwater",
  description: "Water came through the roof",
  status,
  amountCents: 10_000 + id,
  reportedOn,
  channel: "web",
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
  stage: status === "open" ? "filed" : status === "in review" ? "in_review" : "decided",
  openBlockingConditions: 0,
});

/** Claims of organisation 2, with days that repeat so the id decides the order within a day. */
const SEEDED = Array.from({ length: 23 }, (_, index) =>
  claimOf(index + 1, `2026-07-${String(10 + (index % 5)).padStart(2, "0")}`, (["open", "in review", "approved", "rejected"] as const)[index % 4]),
);

/** A store in memory that orders, filters and pages like the query in the database. */
function memoryStore(claims: Claim[] = SEEDED, tenantOf: (claim: Claim) => number = () => 2) {
  const newestFirst = (a: Claim, b: Claim) => b.reportedOn.localeCompare(a.reportedOn) || b.id - a.id;
  const isAfter = (claim: Claim, after: ListRequest["after"]) =>
    after === undefined || claim.reportedOn < after.reportedOn || (claim.reportedOn === after.reportedOn && claim.id < after.id);
  const stored: { tenant: number; claim: Claim }[] = claims.map((claim) => ({ tenant: tenantOf(claim), claim }));
  const store: ClaimStore = {
    list: vi.fn(async (tenant: number, { status, owner, stage, after, limit }: ListRequest, personId: number) =>
      stored
        .filter((row) => row.tenant === tenant && (status === null || row.claim.status === status) && isAfter(row.claim, after))
        .filter((row) => owner === null || row.claim.ownerId === (owner === "mine" ? personId : null))
        .filter((row) => stage === null || row.claim.stage === stage)
        .map((row) => row.claim)
        .sort(newestFirst)
        .slice(0, limit),
    ),
    find: vi.fn(async (tenant: number, id: number) => stored.find((row) => row.tenant === tenant && row.claim.id === id)?.claim),
    // Like the statement: only on the organisation's policy, and only by a person of it.
    file: vi.fn(async (tenant: number, input: { policyNumber: string; description: string; amountCents: number }, reportedOn: string, email: string) => {
      if (input.policyNumber !== "RD-00000001" || email !== "riley@example.com") return undefined;
      const claim = { ...claimOf(stored.length + 1, reportedOn), ...input, filedBy: "Riley Made-up", filedById: 2 };
      stored.push({ tenant, claim });
      return claim;
    }),
    // Like the statement: only an undecided claim of the organisation, only by a person of it who did not file it.
    decide: vi.fn(async (tenant: number, id: number, { status, note }: Decision, email: string, decidedOn: string) => {
      const row = stored.find((item) => item.tenant === tenant && item.claim.id === id);
      const decider = MEMBERS[email];
      if (row === undefined || !["open", "in review"].includes(row.claim.status) || decider === undefined) return undefined;
      if (row.claim.filedById === decider.personId) return undefined;
      row.claim = { ...row.claim, status, decisionNote: note, decidedOn, decidedBy: "Riley Made-up" };
      return row.claim;
    }),
    owners: vi.fn(async () => []),
    findOwner: vi.fn(async () => undefined),
    take: vi.fn(async () => undefined),
    assign: vi.fn(async () => undefined),
    editDetails: vi.fn(async () => undefined),
    moveStage: vi.fn(async () => undefined),
  };
  return { store, stored };
}

describe("readListQuery", () => {
  it("gives every claim, 20 at a time, from the start", () => {
    expect(readListQuery({})).toEqual({ ok: true, request: { status: null, owner: null, stage: null, after: undefined, limit: 20 } });
  });

  it.each(["mine", "unassigned"])("filters by the owner %s", (owner) => {
    expect(readListQuery({ owner })).toMatchObject({ ok: true, request: { owner } });
  });

  it.each(["open", "in review", "approved", "rejected"])("filters by %s", (status) => {
    expect(readListQuery({ status })).toMatchObject({ ok: true, request: { status } });
  });

  it.each([
    ["1", 1],
    ["50", 50],
  ])("takes a limit of %s", (limit, number) => {
    expect(readListQuery({ limit })).toMatchObject({ ok: true, request: { limit: number } });
  });

  it.each([
    ["status", { status: "closed" }],
    ["status", { status: ["open", "approved"] }],
    ["status", { status: "open,approved" }],
    ["limit", { limit: "0" }],
    ["limit", { limit: "51" }],
    ["limit", { limit: "1.5" }],
    ["limit", { limit: "1e1" }],
    ["limit", { limit: "" }],
    ["cursor", { cursor: "made-up" }],
    ["cursor", { cursor: "" }],
    ["cursor", { cursor: "a".repeat(201) }],
    ["owner", { owner: "Mine" }],
    ["owner", { owner: "someone" }],
    ["stage", { stage: "In review" }],
    ["stage", { stage: "in review" }],
    ["stage", { stage: ["filed", "closed"] }],
  ])("refuses a wrong %s and names it", (field, query) => {
    const read = readListQuery(query);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.answer).toMatchObject({ status: 400, body: { error: { code: "bad_request", field } } });
  });

  it("takes a cursor only with the filter it was made with", () => {
    const cursor = encodeCursor({ reportedOn: "2026-07-12", id: 7, status: "open", owner: null, stage: null });
    expect(readListQuery({ status: "open", cursor })).toMatchObject({ ok: true, request: { after: { reportedOn: "2026-07-12", id: 7 } } });
    for (const query of [{ cursor }, { status: "approved", cursor }, { status: "open", owner: "mine", cursor }]) {
      expect(readListQuery(query)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "cursor" } } } });
    }
  });

  it("takes a cursor only with the owner filter it was made with", () => {
    const cursor = encodeCursor({ reportedOn: "2026-07-12", id: 7, status: null, owner: "mine", stage: null });
    expect(readListQuery({ owner: "mine", cursor })).toMatchObject({ ok: true, request: { owner: "mine", after: { owner: "mine" } } });
    for (const query of [{ cursor }, { owner: "unassigned", cursor }]) {
      expect(readListQuery(query)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "cursor" } } } });
    }
  });

  it.each(["filed", "gathering_evidence", "in_review", "decided", "paying", "closed"])("filters by the stage %s", (stage) => {
    expect(readListQuery({ stage })).toMatchObject({ ok: true, request: { stage } });
  });

  it("names the stages when one is wrong", () => {
    expect(readListQuery({ stage: "done" })).toMatchObject({ ok: false, answer: { body: { error: { field: "stage", message: "Choose one of the stages." } } } });
  });

  it("takes a cursor only with the stage filter it was made with", () => {
    const cursor = encodeCursor({ reportedOn: "2026-07-12", id: 7, status: null, owner: null, stage: "in_review" });
    expect(readListQuery({ stage: "in_review", cursor })).toMatchObject({ ok: true, request: { stage: "in_review", after: { stage: "in_review" } } });
    for (const query of [{ cursor }, { stage: "filed", cursor }]) {
      expect(readListQuery(query)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "cursor" } } } });
    }
  });

  it("reads a cursor made before the stage filter as one without it", () => {
    const older = Buffer.from(JSON.stringify({ r: "2026-07-12", i: 7, s: null, o: null })).toString("base64url");
    expect(decodeCursor(older)).toEqual({ reportedOn: "2026-07-12", id: 7, status: null, owner: null, stage: null });
    expect(readListQuery({ cursor: older })).toMatchObject({ ok: true, request: { stage: null, after: { id: 7 } } });
    expect(readListQuery({ stage: "closed", cursor: older })).toMatchObject({ ok: false, answer: { body: { error: { field: "cursor" } } } });
  });

  it("reads a cursor made before the owner filter as one without it", () => {
    const older = Buffer.from(JSON.stringify({ r: "2026-07-12", i: 7, s: null })).toString("base64url");
    expect(decodeCursor(older)).toEqual({ reportedOn: "2026-07-12", id: 7, status: null, owner: null, stage: null });
    expect(readListQuery({ cursor: older })).toMatchObject({ ok: true, request: { owner: null, after: { id: 7 } } });
    expect(readListQuery({ owner: "unassigned", cursor: older })).toMatchObject({ ok: false, answer: { body: { error: { field: "cursor" } } } });
  });
});

describe("the cursor", () => {
  it("comes back as it was", () => {
    for (const owner of [null, "mine", "unassigned"] as const) {
      const cursor = { reportedOn: "2026-07-12", id: 7, status: null, owner, stage: null };
      expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    }
  });

  it("carries the stage filter as g, and comes back with it", () => {
    const cursor = { reportedOn: "2026-07-12", id: 7, status: null, owner: null, stage: "paying" as const };
    const text = encodeCursor(cursor);
    expect(JSON.parse(Buffer.from(text, "base64url").toString("utf8"))).toEqual({ r: "2026-07-12", i: 7, s: null, o: null, g: "paying" });
    expect(decodeCursor(text)).toEqual(cursor);
  });

  it("carries the owner filter as o", () => {
    const text = encodeCursor({ reportedOn: "2026-07-12", id: 7, status: "open", owner: "unassigned", stage: null });
    expect(JSON.parse(Buffer.from(text, "base64url").toString("utf8"))).toEqual({ r: "2026-07-12", i: 7, s: "open", o: "unassigned", g: null });
  });

  it.each([
    ["text that is not base64url", "a+b/"],
    ["JSON of another shape", Buffer.from('{"r":"2026-07-12"}').toString("base64url")],
    ["a day that is not one", Buffer.from('{"r":"2026-13-40","i":1,"s":null}').toString("base64url")],
    ["an id that is too big", Buffer.from('{"r":"2026-07-12","i":2147483648,"s":null}').toString("base64url")],
    ["no JSON", Buffer.from("made up").toString("base64url")],
    ["an owner filter it does not know", Buffer.from('{"r":"2026-07-12","i":1,"s":null,"o":"someone"}').toString("base64url")],
    ["a stage it does not know", Buffer.from('{"r":"2026-07-12","i":1,"s":null,"o":null,"g":"done"}').toString("base64url")],
  ])("refuses %s", (_name, text) => {
    expect(decodeCursor(text)).toBeUndefined();
  });
});

describe("readNewClaim", () => {
  const good = { policyNumber: " RD-00000001 ", description: " The cellar was flooded ", amountCents: 12_345 };

  it("takes a good claim and trims its text", () => {
    expect(readNewClaim(good)).toEqual({ ok: true, claim: { policyNumber: "RD-00000001", description: "The cellar was flooded", amountCents: 12_345 } });
  });

  it.each([
    ["policyNumber", { policyNumber: "" }],
    ["policyNumber", { policyNumber: "   " }],
    ["policyNumber", { policyNumber: "R".repeat(41) }],
    ["policyNumber", { policyNumber: 1 }],
    ["description", { description: "" }],
    ["description", { description: "x".repeat(2_001) }],
    ["amountCents", { amountCents: 0 }],
    ["amountCents", { amountCents: 100_000_001 }],
    ["amountCents", { amountCents: 1.5 }],
    ["amountCents", { amountCents: "100" }],
  ])("refuses a wrong %s and names it", (field, change) => {
    expect(readNewClaim({ ...good, ...change })).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });

  it("takes the largest amount and the longest text", () => {
    expect(readNewClaim({ ...good, policyNumber: "R".repeat(40), description: "x".repeat(2_000), amountCents: 100_000_000 }).ok).toBe(true);
  });

  it.each([null, [], "made up", undefined])("refuses a body that is not an object (%j), without naming a field", (body) => {
    const read = readNewClaim(body);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.answer.body.error).toEqual({ code: "bad_request", message: expect.any(String) });
  });
});

/** The page of an answer, which must be one. */
function pageOf(answer: Answer<ClaimPage>): ClaimPage {
  if (answer.status !== 200 || !("data" in answer.body)) throw new Error("not a page");
  return answer.body;
}

describe("answerClaimList", () => {
  it("walks every page newest first, with no claim missing or twice", async () => {
    const { store } = memoryStore();
    const seen: Claim[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const page = pageOf(await answerClaimList("riley@example.com", "2", { limit: "5", ...(cursor ? { cursor } : {}) }, { find, store }));
      expect(page.data.length).toBeLessThanOrEqual(5);
      seen.push(...page.data);
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    const expected = [...SEEDED].sort((a, b) => b.reportedOn.localeCompare(a.reportedOn) || b.id - a.id);
    expect(seen.map((claim) => claim.id)).toEqual(expected.map((claim) => claim.id));
  });

  it("pages through one status only", async () => {
    const { store } = memoryStore();
    const first = pageOf(await answerClaimList("riley@example.com", "2", { status: "approved", limit: "4" }, { find, store }));
    if (first.nextCursor === null) throw new Error("expected a second page");
    const second = pageOf(await answerClaimList("riley@example.com", "2", { status: "approved", limit: "4", cursor: first.nextCursor }, { find, store }));
    const all = [...first.data, ...second.data];
    expect(all.every((claim) => claim.status === "approved")).toBe(true);
    expect(all).toHaveLength(SEEDED.filter((claim) => claim.status === "approved").length);
    expect(second.nextCursor).toBeNull();
  });

  it("pages through one stage only, says which stage it applied, and keeps it in the next cursor", async () => {
    const { store } = memoryStore();
    const first = await answerClaimList("riley@example.com", "2", { stage: "decided", limit: "6" }, { find, store });
    expect(first).toMatchObject({ status: 200, body: { stage: "decided" } });
    const firstPage = pageOf(first);
    if (firstPage.nextCursor === null) throw new Error("expected a second page");
    expect(decodeCursor(firstPage.nextCursor)).toMatchObject({ stage: "decided" });
    const second = pageOf(await answerClaimList("riley@example.com", "2", { stage: "decided", limit: "6", cursor: firstPage.nextCursor }, { find, store }));
    expect(second.nextCursor).toBeNull();
    const all = [...firstPage.data, ...second.data];
    expect(all.every((claim) => claim.stage === "decided")).toBe(true);
    expect(all.map((claim) => claim.id).toSorted((a, b) => a - b)).toEqual(SEEDED.filter((claim) => claim.stage === "decided").map((claim) => claim.id));
    expect(await answerClaimList("riley@example.com", "2", {}, { find, store })).toMatchObject({ body: { stage: null } });
  });

  it("gives no next page when the last page is exactly full", async () => {
    const { store } = memoryStore(SEEDED.slice(0, 4));
    expect(await answerClaimList("riley@example.com", "2", { limit: "4" }, { find, store })).toMatchObject({ status: 200, body: { nextCursor: null } });
  });

  it("answers 404 for another organisation and 403 without one, and reads no claims", async () => {
    const { store } = memoryStore();
    expect((await answerClaimList("riley@example.com", "1", {}, { find, store })).status).toBe(404);
    expect((await answerClaimList("nobody@example.com", "2", {}, { find, store })).status).toBe(403);
    expect(store.list).not.toHaveBeenCalled();
  });

  it("asks for the signed-in person's claims under mine, pages through them and echoes the filter", async () => {
    const owned = SEEDED.map((claim) => ({ ...claim, ownerId: claim.id % 3 === 0 ? 6 : claim.id % 3 === 1 ? null : 7 }));
    const { store } = memoryStore(owned);
    const seen: Claim[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const answer = pageOf(await answerClaimList("taylor@example.com", "2", { owner: "mine", limit: "3", ...(cursor ? { cursor } : {}) }, { find, store }));
      expect(answer.owner).toBe("mine");
      seen.push(...answer.data);
      if (answer.nextCursor === null) break;
      cursor = answer.nextCursor;
    }
    expect(seen.map((claim) => claim.id).toSorted((a, b) => a - b)).toEqual(owned.filter((claim) => claim.ownerId === 6).map((claim) => claim.id));
    expect(store.list).toHaveBeenCalledWith(2, expect.objectContaining({ owner: "mine" }), 6);
    const unassigned = pageOf(await answerClaimList("taylor@example.com", "2", { owner: "unassigned", limit: "50" }, { find, store }));
    expect(unassigned.owner).toBe("unassigned");
    expect(unassigned.data.every((claim) => claim.ownerId === null)).toBe(true);
    expect(pageOf(await answerClaimList("taylor@example.com", "2", {}, { find, store })).owner).toBeNull();
  });

  it("gives an empty mine list, not an error, to a person who owns nothing", async () => {
    const { store } = memoryStore();
    expect(await answerClaimList("drew@example.com", "2", { owner: "mine" }, { find, store })).toEqual({
      status: 200,
      body: { data: [], nextCursor: null, owner: "mine", stage: null, incidentDetails: true },
    });
  });

  it("answers 400 to a wrong query, and reads no claims", async () => {
    const { store } = memoryStore();
    expect(await answerClaimList("riley@example.com", "2", { limit: "500" }, { find, store })).toMatchObject({ status: 400, body: { error: { field: "limit" } } });
    expect(store.list).not.toHaveBeenCalled();
  });
});

describe("answerClaim", () => {
  const twoOrganisations = () => memoryStore(SEEDED, (claim) => (claim.id === 3 ? 1 : 2));

  it("gives a claim of the person's organisation", async () => {
    const { store } = twoOrganisations();
    expect(await answerClaim("riley@example.com", "2", "4", { find, store })).toEqual({ status: 200, body: SEEDED[3] });
  });

  it.each([
    ["a claim of another organisation", "2", "3"],
    ["a claim that does not exist", "2", "999"],
    ["the address of another organisation", "1", "3"],
  ])("answers 404 for %s", async (_name, organisation, claim) => {
    const { store } = twoOrganisations();
    expect(await answerClaim("riley@example.com", organisation, claim, { find, store })).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  it("answers 404 for an id that is not one, before asking the database", async () => {
    const { store } = twoOrganisations();
    expect((await answerClaim("riley@example.com", "2", "abc", { find, store })).status).toBe(404);
    expect(store.find).not.toHaveBeenCalled();
  });
});

describe("answerFiling", () => {
  const today = () => new Date("2026-08-01T23:30:00-05:00");
  const body = { policyNumber: "RD-00000001", description: "A tree fell on the garage", amountCents: 50_000 };

  it("stores an open claim of the person's organisation, reported today in UTC", async () => {
    const { store, stored } = memoryStore([]);
    const answer = await answerFiling("riley@example.com", "2", body, { find, store }, today);
    expect(answer).toMatchObject({ status: 201, body: { ...body, status: "open", channel: "web", reportedOn: "2026-08-02", decidedOn: null, filedBy: "Riley Made-up" } });
    expect(stored.map((row) => row.tenant)).toEqual([2]);
    expect(store.file).toHaveBeenCalledWith(2, body, "2026-08-02", "riley@example.com", { kind: "person", personId: 2 });
  });

  it("answers 422 for a policy the organisation does not have, while the person is still found", async () => {
    const { store } = memoryStore([]);
    const answer = await answerFiling("riley@example.com", "2", { ...body, policyNumber: "RD-99999999" }, { find, store }, today);
    expect(answer).toMatchObject({ status: 422, body: { error: { code: "unknown_policy", field: "policyNumber" } } });
  });

  it("answers 403 when nothing was filed because the person was removed a moment ago", async () => {
    const { store, stored } = memoryStore([]);
    let asked = 0;
    // Found for the check before filing, gone when asked again after it.
    const removed: FindOrganisation = async () => {
      asked += 1;
      return asked === 1 ? { ...PUDDLE, role: "handler", personId: 9 } : undefined;
    };
    const answer = await answerFiling("removed@example.com", "2", body, { find: removed, store }, today);
    expect(answer).toMatchObject({ status: 403, body: { error: { code: "no_organisation" } } });
    expect(asked).toBe(2);
    expect(stored).toEqual([]);
  });

  it("answers 400 for a wrong body, and stores nothing", async () => {
    const { store } = memoryStore([]);
    expect(await answerFiling("riley@example.com", "2", { ...body, amountCents: -1 }, { find, store }, today)).toMatchObject({
      status: 400,
      body: { error: { field: "amountCents" } },
    });
    expect(store.file).not.toHaveBeenCalled();
  });

  it("answers 404 for another organisation, and stores nothing", async () => {
    const { store } = memoryStore([]);
    expect((await answerFiling("riley@example.com", "1", body, { find, store }, today)).status).toBe(404);
    expect(store.file).not.toHaveBeenCalled();
  });

  it("answers 403 to an admin, before checking the body, and stores nothing", async () => {
    const { store } = memoryStore([]);
    for (const given of [body, { ...body, description: "" }, "made up"]) {
      expect(await answerFiling("drew@example.com", "2", given, { find, store }, today)).toEqual({
        status: 403,
        body: { error: { code: "not_permitted", message: "Your role does not allow this." } },
      });
    }
    expect(store.file).not.toHaveBeenCalled();
  });
});

describe("readDecision", () => {
  it("takes a note, trimmed, and no note from a missing body, a missing note or one of only spaces", () => {
    expect(readDecision({ note: "  Made-up roofer's quote checks out.  " })).toEqual({ ok: true, note: "Made-up roofer's quote checks out.", detailsVersion: null });
    for (const body of [undefined, {}, { note: "" }, { note: "   " }]) expect(readDecision(body)).toEqual({ ok: true, note: null, detailsVersion: null });
  });

  it("refuses a note with a null character, which PostgreSQL cannot keep, naming the note", () => {
    expect(readDecision({ note: "Made-up\u0000note" })).toMatchObject({
      ok: false,
      answer: { status: 400, body: { error: { code: "bad_request", field: "note", message: "Remove the null character from this text." } } },
    });
  });

  it("refuses a field it does not know, such as a misspelt note, without naming an input", () => {
    for (const body of [{ decisionNote: "Made up" }, { note: "Made up", status: "approved" }]) {
      const read = readDecision(body);
      expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request" } } } });
      if (!read.ok) expect(read.answer.body.error.field).toBeUndefined();
    }
  });

  it("takes a note of 1,000 characters and refuses a longer one, naming the note", () => {
    expect(readDecision({ note: "x".repeat(1_000) }).ok).toBe(true);
    // Counted in code points like PostgreSQL's char_length: an umbrella emoji is one character, though two UTF-16 units.
    expect(readDecision({ note: `${"x".repeat(999)}\u{1F302}` }).ok).toBe(true);
    expect(readDecision({ note: `${"x".repeat(1_000)}\u{1F302}` })).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "note" } } } });
    for (const body of [{ note: "x".repeat(1_001) }, { note: 7 }, "made up", []]) {
      expect(readDecision(body)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field: "note" } } } });
    }
  });
});

describe("answerDecision", () => {
  const today = () => new Date("2026-08-01T23:30:00-05:00");
  // Claim 1 is open, 2 in review, 3 approved and 4 rejected; claim 5 is open in organisation 1.
  const twoOrganisations = () => memoryStore(SEEDED, (claim) => (claim.id === 5 ? 1 : 2));

  it.each([
    ["approves an open claim with a note", "approved", "1", { note: "The made-up quote checks out." }, "The made-up quote checks out."],
    ["rejects a claim in review without a note", "rejected", "2", {}, null],
    ["approves without a body", "approved", "2", undefined, null],
  ] as const)("%s, today in UTC, by the person", async (_name, status, claim, body, note) => {
    const { store } = twoOrganisations();
    const answer = await answerDecision("riley@example.com", "2", claim, status, body, { find, store }, today);
    expect(answer).toEqual({ status: 200, body: expect.objectContaining({ id: Number(claim), status, decidedOn: "2026-08-02", decidedBy: "Riley Made-up", decisionNote: note }) });
    expect(store.decide).toHaveBeenCalledWith(2, Number(claim), { status, note, detailsVersion: null }, "riley@example.com", "2026-08-02", { kind: "person", personId: 2 });
  });

  it.each([
    ["approved", "3"],
    ["rejected", "4"],
  ])("answers 409 for a claim that is %s already, and changes nothing", async (_status, claim) => {
    const { store } = twoOrganisations();
    const before = JSON.stringify(SEEDED);
    expect(await answerDecision("riley@example.com", "2", claim, "approved", {}, { find, store }, today)).toMatchObject({ status: 409, body: { error: { code: "already_decided" } } });
    expect(JSON.stringify(SEEDED)).toBe(before);
  });

  it("lets only the first of two decisions at once through", async () => {
    const { store } = twoOrganisations();
    const answers = await Promise.all([
      answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store }, today),
      answerDecision("riley@example.com", "2", "1", "rejected", {}, { find, store }, today),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
  });

  it.each([
    ["a claim of another organisation", "2", "5"],
    ["a claim that does not exist", "2", "999"],
    ["the address of another organisation", "1", "5"],
    ["an id that is not one", "2", "abc"],
  ])("answers 404 for %s", async (_name, organisation, claim) => {
    const { store } = twoOrganisations();
    expect(await answerDecision("riley@example.com", organisation, claim, "approved", {}, { find, store }, today)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  it("answers 400 for a note that is too long, and decides nothing", async () => {
    const { store } = twoOrganisations();
    const answer = await answerDecision("riley@example.com", "2", "1", "approved", { note: "x".repeat(1_001) }, { find, store }, today);
    expect(answer).toMatchObject({ status: 400, body: { error: { field: "note" } } });
    expect(store.decide).not.toHaveBeenCalled();
  });

  it("answers 403 when the person is not in the organisation any more, and the claim stays undecided", async () => {
    const { store } = twoOrganisations();
    const gone: FindOrganisation = async () => ({ ...PUDDLE, role: "manager", personId: 9 });
    expect(await answerDecision("removed@example.com", "2", "1", "approved", {}, { find: gone, store }, today)).toMatchObject({ status: 403, body: { error: { code: "no_organisation" } } });
    expect((await store.find(2, 1))?.status).toBe("open");
  });

  it.each(["taylor@example.com", "drew@example.com"])("answers 403 to %s, whose role cannot decide, and decides nothing", async (email) => {
    const { store } = twoOrganisations();
    expect(await answerDecision(email, "2", "1", "approved", { note: "x".repeat(1_001) }, { find, store }, today)).toEqual({
      status: 403,
      body: { error: { code: "not_permitted", message: "Your role does not allow this." } },
    });
    expect(store.decide).not.toHaveBeenCalled();
    expect(store.find).not.toHaveBeenCalled();
  });

  it("lets an adjuster decide a claim someone else filed", async () => {
    const { store } = memoryStore([{ ...claimOf(1, "2026-07-10"), filedById: 2 }]);
    expect(await answerDecision("casey@example.com", "2", "1", "approved", {}, { find, store }, today)).toMatchObject({ status: 200, body: { status: "approved" } });
  });

  /** A store whose decision changed nothing, and whose claim 1 is this one. */
  const unchanged = (claim: Claim | undefined) => {
    const store: ClaimStore = {
      list: vi.fn(),
      file: vi.fn(),
      decide: vi.fn(async () => undefined),
      find: vi.fn(async () => claim),
      owners: vi.fn(),
      findOwner: vi.fn(),
      take: vi.fn(),
      editDetails: vi.fn(),
      assign: vi.fn(),
      moveStage: vi.fn(),
    };
    return store;
  };

  it("answers 403 own_claim for an undecided claim the person filed", async () => {
    const store = unchanged({ ...claimOf(1, "2026-07-10", "in review"), filedById: 2 });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store }, today)).toEqual({
      status: 403,
      body: { error: { code: "own_claim", message: "You filed this claim, so someone else must decide it." } },
    });
  });

  it("refuses the person's own claim also in the store, like the statement", async () => {
    const { store, stored } = memoryStore([{ ...claimOf(1, "2026-07-10"), filedById: 2 }]);
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store }, today)).toMatchObject({ status: 403, body: { error: { code: "own_claim" } } });
    expect(stored[0]?.claim.status).toBe("open");
  });

  it("answers 409 for a decided claim, also when the person filed it", async () => {
    const store = unchanged({ ...claimOf(1, "2026-07-10", "approved"), filedById: 2 });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store }, today)).toMatchObject({ status: 409, body: { error: { code: "already_decided" } } });
  });

  it("answers 403 conditions_open for an approval while a blocking condition is open, after the person's own claim", async () => {
    const blocked = { ...claimOf(1, "2026-07-10", "in review"), filedById: 7, openBlockingConditions: 2 };
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store: unchanged(blocked) }, today)).toEqual({
      status: 403,
      body: { error: { code: "conditions_open", message: "Clear or waive every blocking condition before approving this claim." } },
    });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store: unchanged({ ...blocked, filedById: 2 }) }, today)).toMatchObject({
      body: { error: { code: "own_claim" } },
    });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store: unchanged({ ...blocked, status: "approved" }) }, today)).toMatchObject({
      body: { error: { code: "already_decided" } },
    });
  });

  it("never answers conditions_open to a rejection", async () => {
    const blocked = { ...claimOf(1, "2026-07-10", "in review"), filedById: 7, openBlockingConditions: 2 };
    expect(await answerDecision("riley@example.com", "2", "1", "rejected", {}, { find, store: unchanged(blocked) }, today)).toMatchObject({
      body: { error: { code: "no_organisation" } },
    });
  });

  it("answers 404 when nothing was decided and the claim is not there", async () => {
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store: unchanged(undefined) }, today)).toMatchObject({ status: 404 });
  });

  it.each([
    ["someone else filed", 7],
    ["has no known filer", null],
  ])("answers 403 no_organisation for an undecided claim that %s", async (_name, filedById) => {
    const store = unchanged({ ...claimOf(1, "2026-07-10"), filedById });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store }, today)).toMatchObject({ status: 403, body: { error: { code: "no_organisation" } } });
  });
});

const REQUEST_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const RILEY: AuditActor = { kind: "person", personId: 2 };
const TAYLOR: AuditActor = { kind: "person", personId: 6 };

describe("isRefusal", () => {
  it("knows a refusal of the database by its code and the name of its rule, also inside the error that carries it", () => {
    const refusal = Object.assign(new Error("refused"), { code: "23514", constraint: "claims_conditions_cleared" });
    expect(isRefusal(refusal, "claims_conditions_cleared")).toBe(true);
    expect(isRefusal(new Error("wrapped", { cause: refusal }), "claims_conditions_cleared")).toBe(true);
    expect(isRefusal(refusal, "claims_status")).toBe(false);
    expect(isRefusal({ ...refusal, code: "23505" }, "claims_conditions_cleared")).toBe(false);
    expect(isRefusal("refused", "claims_conditions_cleared")).toBe(false);
  });
});

describe("createClaimStore", () => {
  const row = { ...claimOf(4, "2026-07-12"), status: "in review" };
  /**
   * A transaction that runs the work on the same questions, and notes whether it was kept or undone, and the settings
   * that named the actor and the request, which it keeps apart from the other questions.
   */
  const ends: string[] = [];
  const settings: unknown[][] = [];
  const transaction: Transaction = async (work) => {
    const inside: Query = async (sql, values) => {
      if (sql.includes("set_config(")) {
        settings.push(values ?? []);
        return { rows: [] };
      }
      return current(sql, values);
    };
    try {
      const result = await work(inside);
      ends.push("commit");
      return result;
    } catch (error) {
      ends.push("rollback");
      throw error;
    }
  };
  let current: Query = async () => ({ rows: [] });
  const storeOf = (query: Query) => {
    current = query;
    ends.length = 0;
    settings.length = 0;
    return createClaimStore(query, transaction, () => REQUEST_ID);
  };

  function recording(rows: unknown[] = [row]) {
    const asked: { sql: string; values: unknown[] | undefined }[] = [];
    const store = storeOf(async (sql, values) => {
      asked.push({ sql, values });
      return { rows };
    });
    return { store, asked };
  }

  it("asks for one organisation's claims, newest first, with every value as a parameter", async () => {
    const { store, asked } = recording();
    const after = { reportedOn: "2026-07-20", id: 9, status: "in review" as const, owner: "mine" as const, stage: "in_review" as const };
    expect(await store.list(2, { status: "in review", owner: "mine", stage: "in_review", after, limit: 6 }, 6)).toEqual([row]);
    expect(asked[0]?.values).toEqual([2, "in review", "2026-07-20", 9, 6, "mine", 6, "in_review"]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1");
    expect(asked[0]?.sql).toContain("ORDER BY claims.reported_on DESC, claims.id DESC");
  });

  it("asks without a filter or a cursor with empty values", async () => {
    const { store, asked } = recording();
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    expect(asked[0]?.values).toEqual([2, null, null, null, 21, null, 6, null]);
  });

  it("finds a claim only inside the organisation", async () => {
    const { store, asked } = recording([]);
    expect(await store.find(2, 4)).toBeUndefined();
    expect(asked[0]?.values).toEqual([2, 4]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
  });

  it("files on a policy of the organisation, looked up by its number, by a person of the organisation", async () => {
    const { store, asked } = recording();
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", " Riley@Example.com ", RILEY);
    expect(asked[0]?.values).toEqual([2, "RD-00000004", "Made up", 100, "2026-08-02", "riley@example.com", null, null, null]);
    expect(asked[0]?.sql).toContain("WHERE policies.tenant_id = $1 AND policies.policy_number = $2");
    expect(asked[0]?.sql).toContain("JOIN people ON people.tenant_id = policies.tenant_id AND people.email = $6");
    expect(asked[0]?.sql).toContain("filed_by, incident_on");
    expect(asked[0]?.sql).toContain("'web', people.id");
  });

  it("decides one undecided claim of the organisation in one statement, by a person of the organisation, and reads nothing more when nothing changed", async () => {
    const { store, asked } = recording([]);
    expect(await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, " Riley@Example.com ", "2026-08-02", RILEY)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([2, 4, "approved", null, "2026-08-02", "riley@example.com", null]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')");
    expect(asked[0]?.sql).toContain("AND people.tenant_id = $1 AND people.email = $6");
    expect(asked[0]?.sql).toContain("AND claims.filed_by IS DISTINCT FROM people.id");
  });

  it("approves only without a blocking condition that is open or received, and reads the count in every claim", async () => {
    const { store, asked } = recording([]);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("AND ($3::text <> 'approved' OR NOT EXISTS (");
    expect(sql).toContain("blocking.tenant_id = $1 AND blocking.claim_id = $2 AND blocking.blocking AND blocking.status IN ('open', 'received')");
    await store.find(2, 4);
    expect(asked[1]?.sql).toContain('AS "openBlockingConditions"');
  });

  it("answers nothing when the guard of the database refuses an approval, so the answer says why, and lets every other error through", async () => {
    const refusal = (constraint: string) => Object.assign(new Error("refused"), { code: "23514", constraint });
    const refused = storeOf(async () => {
      throw refusal("claims_conditions_cleared");
    });
    expect(await refused.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY)).toBeUndefined();
    expect(ends).toEqual(["rollback"]);
    const other = storeOf(async () => {
      throw refusal("claims_status");
    });
    await expect(other.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY)).rejects.toThrow("refused");
  });

  it("answers a decision with the claim read again by a fresh statement", async () => {
    const asked: string[] = [];
    const fresh = { ...row, status: "approved", owner: "Morgan Example", ownerId: 4, assignedBy: "Jordan Example", assignedOn: "2026-08-02" };
    const store = storeOf(async (sql) => {
      asked.push(sql);
      return { rows: [asked.length === 1 ? { ...row, status: "approved" } : fresh] };
    });
    expect(await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY)).toEqual(fresh);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("WITH decided AS");
    expect(asked[1]).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
    expect(asked[1]).not.toContain("UPDATE");
  });

  it("decides and reads the answer in one transaction, so a failed read undoes the decision", async () => {
    let calls = 0;
    const store = storeOf(async (sql) => {
      calls += 1;
      if (calls === 2) throw new Error("the connection broke");
      expect(sql).toContain("WITH decided AS");
      return { rows: [{ ...row, status: "approved" }] };
    });
    await expect(store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY)).rejects.toThrow("the connection broke");
    expect([calls, ends]).toEqual([2, ["rollback"]]);
    const kept = storeOf(async () => ({ rows: [{ ...row, status: "approved" }] }));
    await kept.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    expect(ends).toEqual(["commit"]);
  });

  it("answers the decision's own row when the fresh read finds nothing", async () => {
    let calls = 0;
    const store = storeOf(async () => {
      calls += 1;
      return { rows: calls === 1 ? [{ ...row, status: "approved" }] : [] };
    });
    expect(await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY)).toMatchObject({ id: 4, status: "approved" });
  });

  it("filters the list by the owner inside the organisation", async () => {
    const { store, asked } = recording();
    await store.list(2, { status: null, owner: "unassigned", stage: null, after: undefined, limit: 21 }, 6);
    expect(asked[0]?.sql).toContain("AND ($6::text IS NULL OR ($6::text = 'mine' AND claims.owner_id = $7::int) OR ($6::text = 'unassigned' AND claims.owner_id IS NULL))");
  });

  it("names the owner and the latest change of owner from the organisation's own people, in every read", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    for (const { sql } of asked) {
      expect(sql).toContain("LEFT JOIN people AS owners ON owners.tenant_id = claims.tenant_id AND owners.id = claims.owner_id");
      for (const name of ['"owner"', '"ownerId"', 'latest.assigned_by_name AS "assignedBy"', 'latest.assigned_on AS "assignedOn"']) expect(sql).toContain(name);
    }
  });

  it("reads the latest change of owner from the audit log of the claim's own organisation, in every read and every decision", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    const names = ["claims", "claims", "filed", "decided", "claims"];
    expect(asked).toHaveLength(names.length);
    for (const [index, { sql }] of asked.entries()) {
      const name = names[index];
      expect(sql).toContain(
        `WHERE audit_log.tenant_id = ${name}.tenant_id AND audit_log.claim_id = ${name}.id AND audit_log.action = 'claim.owner_changed'`,
      );
      expect(sql).toContain("LEFT JOIN people AS assigners ON assigners.tenant_id = audit_log.tenant_id AND assigners.id = audit_log.actor_id");
      expect(sql).toContain("(audit_log.occurred_at AT TIME ZONE 'UTC')::date::text AS assigned_on");
      // The highest id of a claim is its latest change.
      expect(sql).toContain("ORDER BY audit_log.id DESC");
      expect(sql).not.toContain("claim_assignments");
    }
  });

  it("reads the history only where it changes nothing, and writes claim_assignments only with a take or an assignment", async () => {
    const { store, asked } = recording([]);
    await store.find(2, 4);
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    await store.owners(2, ["handler"]);
    await store.findOwner(2, 6, ["handler"]);
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    await store.take(2, 4, "taylor@example.com", ["handler"], TAYLOR);
    await store.assign(2, 4, { ownerId: 6, currentOwnerId: null }, "riley@example.com", ["handler"], RILEY);
    // The triggers of the database write the history; no statement does.
    for (const { sql } of asked) expect(sql).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE)\s+audit_log/i);
    const withChanges = asked.filter(({ sql }) => sql.includes("claim_assignments")).map(({ sql }) => sql);
    expect(withChanges).toHaveLength(2);
    for (const sql of withChanges) {
      expect(sql).toContain("INSERT INTO claim_assignments (tenant_id, claim_id, previous_owner_id, owner_id, assigned_by)");
      expect(sql.match(/claim_assignments/g)).toHaveLength(1);
    }
  });

  it("takes only a claim nobody owns, for a person of the organisation with a role that owns claims, and records it", async () => {
    const { store, asked } = recording([]);
    expect(await store.take(2, 4, " Taylor@Example.com ", ["handler", "adjuster"], TAYLOR)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([2, 4, "taylor@example.com", ["handler", "adjuster"]]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.owner_id IS NULL");
    expect(sql).toContain("AND takers.tenant_id = $1 AND takers.email = $3 AND takers.role = ANY($4::text[])");
    expect(sql).toContain("INSERT INTO claim_assignments (tenant_id, claim_id, previous_owner_id, owner_id, assigned_by)");
    expect(sql).toContain("RETURNING claims.*, takers.id AS changed_by, takers.name AS changed_by_name");
    // The answer names the change from the update itself, at the moment of the transaction, which the trigger keeps too.
    expect(sql).toContain("SELECT taken.changed_by_name AS assigned_by_name, (now() AT TIME ZONE 'UTC')::date::text AS assigned_on");
    expect(sql).toContain('recorded.assigned_by_name AS "assignedBy"');
    expect(sql).toContain("LEFT JOIN people AS owners ON owners.tenant_id = taken.tenant_id AND owners.id = taken.owner_id");
  });

  it("assigns only while the owner is the one seen, to a person of the organisation with a role that owns claims, and records it", async () => {
    const { store, asked } = recording([]);
    expect(await store.assign(2, 4, { ownerId: 7, currentOwnerId: null }, " Riley@Example.com ", ["handler", "adjuster"], RILEY)).toBeUndefined();
    expect(asked[0]?.values).toEqual([2, 4, 7, null, "riley@example.com", ["handler", "adjuster"]]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("AND claims.owner_id IS NOT DISTINCT FROM $4::int");
    expect(sql).toContain("AND $3::int IS DISTINCT FROM $4::int");
    expect(sql).toContain("AND assigners.tenant_id = $1 AND assigners.email = $5");
    expect(sql).toContain("owners.tenant_id = $1 AND owners.id = $3::int AND owners.role = ANY($6::text[])");
    expect(sql).toContain("INSERT INTO claim_assignments (tenant_id, claim_id, previous_owner_id, owner_id, assigned_by)");
    expect(sql).toContain("SELECT tenant_id, id, $4::int, owner_id, changed_by FROM assigned");
    expect(sql).toContain("RETURNING claims.*, assigners.id AS changed_by, assigners.name AS changed_by_name");
    expect(sql).toContain("SELECT assigned.changed_by_name AS assigned_by_name, (now() AT TIME ZONE 'UTC')::date::text AS assigned_on");
  });

  it("lists and finds possible owners only inside the organisation and with the roles asked for", async () => {
    const { store, asked } = recording([{ id: 6, name: "Taylor Example", role: "handler" }]);
    expect(await store.owners(2, ["handler", "adjuster"])).toEqual([{ id: 6, name: "Taylor Example", role: "handler" }]);
    expect(await store.findOwner(2, 6, ["handler", "adjuster"])).toEqual({ id: 6, name: "Taylor Example", role: "handler" });
    expect(asked.map(({ values }) => values)).toEqual([
      [2, ["handler", "adjuster"]],
      [2, 6, ["handler", "adjuster"]],
    ]);
    expect(asked[0]?.sql).toContain("WHERE tenant_id = $1 AND role = ANY($2::text[])");
    expect(asked[0]?.sql).toContain("ORDER BY id");
    expect(asked[1]?.sql).toContain("WHERE tenant_id = $1 AND id = $2 AND role = ANY($3::text[])");
    expect(asked.every(({ sql }) => !sql.includes("email"))).toBe(true);
    await expect(recording([{ id: 6, name: "Taylor Example", role: "owner" }]).store.owners(2, ["handler"])).rejects.toThrow();
  });

  it("names who decided, from the organisation's own people", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    expect(asked[0]?.sql).toContain("LEFT JOIN people AS deciders ON deciders.tenant_id = claims.tenant_id AND deciders.id = claims.decided_by");
  });

  it("names who filed, from the organisation's own people, in every answer", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    const [found, listed, filed, decided] = asked.map(({ sql }) => sql);
    for (const [sql, name] of [
      [found, "claims"],
      [listed, "claims"],
      [filed, "filed"],
      [decided, "decided"],
    ] as const) {
      expect(sql).toContain(`LEFT JOIN people AS filers ON filers.tenant_id = ${name}.tenant_id AND filers.id = ${name}.filed_by`);
      expect(sql).toContain('filers.name AS "filedBy"');
      expect(sql).toContain(`${name}.filed_by AS "filedById"`);
    }
  });

  it("reads the filer's name, or nothing for a claim from before filers were recorded", async () => {
    expect(await recording([{ ...row, filedBy: "Riley Made-up" }]).store.find(2, 4)).toMatchObject({ filedBy: "Riley Made-up" });
    expect(await recording([{ ...row, filedBy: null }]).store.find(2, 4)).toMatchObject({ filedBy: null });
    await expect(recording([{ ...row, filedBy: 7 }]).store.find(2, 4)).rejects.toThrow();
  });

  it("reads the filer's id, or nothing", async () => {
    expect(await recording([{ ...row, filedById: 6 }]).store.find(2, 4)).toMatchObject({ filedById: 6 });
    expect(await recording([{ ...row, filedById: null }]).store.find(2, 4)).toMatchObject({ filedById: null });
    await expect(recording([{ ...row, filedById: "6" }]).store.find(2, 4)).rejects.toThrow();
  });

  it("fails on a row of another shape", async () => {
    const { store } = recording([{ ...row, status: "lost" }]);
    await expect(store.find(2, 4)).rejects.toThrow();
  });
  it("runs each write in a transaction of its own that names the person and the request, and every read outside one", async () => {
    const { store, asked } = recording([]);
    await store.find(2, 4);
    await store.list(2, { status: null, owner: null, stage: null, after: undefined, limit: 21 }, 6);
    await store.owners(2, ["handler"]);
    await store.findOwner(2, 6, ["handler"]);
    expect([ends, settings]).toEqual([[], []]);
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: null }, "riley@example.com", "2026-08-02", RILEY);
    await store.take(2, 4, "taylor@example.com", ["handler"], TAYLOR);
    await store.assign(2, 4, { ownerId: 6, currentOwnerId: null }, "riley@example.com", ["handler"], RILEY);
    expect(ends).toEqual(["commit", "commit", "commit", "commit"]);
    expect(settings).toEqual([
      ["person", "2", REQUEST_ID],
      ["person", "2", REQUEST_ID],
      ["person", "6", REQUEST_ID],
      ["person", "2", REQUEST_ID],
    ]);
    // The statements write no history: the triggers of the database do.
    expect(asked.every(({ sql }) => !/(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE)\s+audit_log/i.test(sql))).toBe(true);
  });

  it("names the request of the moment of each write, and none outside a request", async () => {
    const ids: (string | undefined)[] = ["made-up-first", undefined];
    const said: unknown[][] = [];
    const store = createClaimStore(async () => ({ rows: [] }), async (work) => work(async (sql, values) => (sql.includes("set_config(") && said.push(values ?? []), { rows: [] })), () => ids.shift());
    await store.take(2, 4, "taylor@example.com", ["handler"], TAYLOR);
    await store.take(2, 4, "taylor@example.com", ["handler"], { kind: "system" });
    expect(said).toEqual([
      ["person", "6", "made-up-first"],
      ["system", "", ""],
    ]);
  });

  it("files the incident facts as parameters, and never the deadlines or the version", async () => {
    const { store, asked } = recording();
    const incident = { incidentOn: "2026-07-30", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm" as const };
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100, incident }, "2026-08-02", "riley@example.com", RILEY);
    expect(asked[0]?.values).toEqual([2, "RD-00000004", "Made up", 100, "2026-08-02", "riley@example.com", "2026-07-30", "14 Puddle Lane, Drizzleton", "storm"]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("filed_by, incident_on, incident_place, cause)");
    expect(sql).toContain("people.id, $7::date, $8::text, $9::text");
    expect(sql.slice(0, sql.indexOf("RETURNING"))).not.toMatch(/assign_by|decide_by|details_version/);
  });

  it("reads the incident facts, the version, the cover of the policy and the deadlines in every read", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    const sql = asked[0]?.sql ?? "";
    for (const column of [
      'claims.incident_on::text AS "incidentOn"',
      'claims.incident_place AS "incidentPlace"',
      "claims.cause",
      'claims.details_version AS "detailsVersion"',
      'policies.cover_limit_cents AS "coverLimitCents"',
      'policies.deductible_cents AS "deductibleCents"',
      'claims.assign_by::text AS "assignBy"',
      'claims.decide_by::text AS "decideBy"',
    ]) {
      expect(sql).toContain(column);
    }
  });

  it("reads a cause this API does not know, so one written by a newer API never fails a read", async () => {
    expect(await recording([{ ...row, cause: "hail_storm" }]).store.find(2, 4)).toMatchObject({ cause: "hail_storm" });
    await expect(recording([{ ...row, detailsVersion: 0 }]).store.find(2, 4)).rejects.toThrow();
  });

  it("decides only while the version is the one sent, when one is sent", async () => {
    const { store, asked } = recording([]);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: 3 }, "riley@example.com", "2026-08-02", RILEY);
    expect(asked[0]?.values).toEqual([2, 4, "approved", null, "2026-08-02", "riley@example.com", 3]);
    expect(asked[0]?.sql).toContain("AND ($7::int IS NULL OR claims.details_version = $7::int)");
  });

  it("edits the facts of an undecided claim of the organisation at the version seen, by a person whose role may edit", async () => {
    const { store, asked } = recording([]);
    const roles = ["handler", "adjuster", "manager"] as const;
    expect(await store.editDetails(2, 4, { cause: "flood" }, 1, " Taylor@Example.com ", roles, TAYLOR)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([2, 4, 1, null, null, "flood", "taylor@example.com", roles]);
    const sql = asked[0]?.sql ?? "";
    for (const part of [
      "claims.tenant_id = $1",
      "editors.tenant_id = $1",
      "claims.details_version = $3",
      "claims.status IN ('open', 'in review')",
      "coalesce($4::date, claims.incident_on) <= claims.reported_on",
      "IS DISTINCT FROM (claims.incident_on, claims.incident_place, claims.cause)",
      "editors.email = $7",
      "editors.role = ANY($8::text[])",
    ]) {
      expect(sql).toContain(part);
    }
    const set = sql.slice(sql.indexOf("SET"), sql.indexOf("FROM people"));
    expect(set.match(/(\w+) =/g)).toEqual(["incident_on =", "incident_place =", "cause ="]);
  });

  it("answers an edit with the claim read again in the same transaction, and reads nothing when nothing changed", async () => {
    const asked: string[] = [];
    const fresh = { ...row, cause: "flood", detailsVersion: 2, owner: "Morgan Example", ownerId: 4 };
    const store = storeOf(async (sql) => {
      asked.push(sql);
      return { rows: asked.length === 1 ? [{ id: 4 }] : [fresh] };
    });
    expect(await store.editDetails(2, 4, { cause: "flood" }, 1, "taylor@example.com", ["handler"], TAYLOR)).toEqual(fresh);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("UPDATE claims");
    expect(asked[1]).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
    expect([ends, settings]).toEqual([["commit"], [["person", "6", REQUEST_ID]]]);
    const { store: none, asked: once } = recording([]);
    await none.editDetails(2, 4, { cause: "flood" }, 1, "taylor@example.com", ["handler"], TAYLOR);
    expect(once).toHaveLength(1);
  });

  it("lists one stage with its own parameter, and reads the stage of every claim", async () => {
    const { store, asked } = recording();
    await store.list(2, { status: null, owner: null, stage: "paying", after: undefined, limit: 21 }, 6);
    expect(asked[0]?.values?.[7]).toBe("paying");
    expect(asked[0]?.sql).toContain("AND ($8::text IS NULL OR claims.stage = $8::text)");
    expect(asked[0]?.sql).toMatch(/claims\.stage,\n/);
    expect(await recording([{ ...row, stage: "on_hold" }]).store.find(2, 4)).toMatchObject({ stage: "on_hold" });
  });

  it("files without naming the stage, which the database sets, and answers the claim with it", async () => {
    const { store, asked } = recording([{ ...row, status: "open", stage: "filed" }]);
    expect(await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY)).toMatchObject({ stage: "filed" });
    const sql = asked[0]?.sql ?? "";
    expect(sql.match(/INSERT INTO claims \(([^)]*)\)/)?.[1]).not.toContain("stage");
    expect(sql).toMatch(/filed\.stage/);
  });

  it("moves the stage of a claim of the organisation at the stage seen, with the status it needs, by a person whose role may", async () => {
    const { store, asked } = recording([]);
    const move = { from: "decided", to: "paying", status: "approved", permission: "claims.close" } as const;
    expect(await store.moveStage(2, 4, move, " Riley@Example.com ", ["manager"], RILEY)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([2, 4, "decided", "paying", "approved", "riley@example.com", ["manager"]]);
    const sql = asked[0]?.sql ?? "";
    for (const part of ["claims.tenant_id = $1", "movers.tenant_id = $1", "claims.stage = $3::text", "($5::text IS NULL OR claims.status = $5::text)", "movers.email = $6", "movers.role = ANY($7::text[])"]) {
      expect(sql).toContain(part);
    }
    const set = sql.slice(sql.indexOf("SET"), sql.indexOf("FROM people"));
    expect(set.match(/(\w+) =/g)).toEqual(["stage ="]);
  });

  it("answers a move with the claim read again in the same transaction, and reads nothing when nothing changed", async () => {
    const asked: string[] = [];
    const fresh = { ...row, stage: "gathering_evidence" };
    const store = storeOf(async (sql) => {
      asked.push(sql);
      return { rows: asked.length === 1 ? [{ id: 4 }] : [fresh] };
    });
    const move = { from: "in_review", to: "gathering_evidence", status: null, permission: "claims.stage" } as const;
    expect(await store.moveStage(2, 4, move, "taylor@example.com", ["handler"], TAYLOR)).toEqual(fresh);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("UPDATE claims");
    expect(asked[1]).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
    expect([ends, settings]).toEqual([["commit"], [["person", "6", REQUEST_ID]]]);
    const { store: none, asked: once } = recording([]);
    await none.moveStage(2, 4, move, "taylor@example.com", ["handler"], TAYLOR);
    expect(once).toHaveLength(1);
  });

  it("never writes the version, the history, the policies or the organisations", async () => {
    const { store, asked } = recording([]);
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com", RILEY);
    await store.decide(2, 4, { status: "approved", note: null, detailsVersion: 1 }, "riley@example.com", "2026-08-02", RILEY);
    await store.take(2, 4, "taylor@example.com", ["handler"], TAYLOR);
    await store.assign(2, 4, { ownerId: 6, currentOwnerId: null }, "riley@example.com", ["handler"], RILEY);
    await store.editDetails(2, 4, { incidentOn: "2026-07-01" }, 1, "taylor@example.com", ["handler"], TAYLOR);
    await store.moveStage(2, 4, { from: "filed", to: "in_review", status: null, permission: "claims.stage" }, "taylor@example.com", ["handler"], TAYLOR);
    for (const { sql } of asked) {
      // Each SET and each list of inserted columns is one line.
      expect(sql).not.toMatch(/SET [^\n]*(details_version|assign_by|decide_by)|INSERT INTO claims \([^)]*(details_version|assign_by|decide_by)/);
      expect(sql).not.toMatch(/(INSERT INTO|UPDATE)\s+(audit_log|policies|tenants)/i);
    }
  });
});

describe("readIncidentClaim", () => {
  const today = "2026-08-02";
  const body = {
    policyNumber: "RD-00000001",
    description: "A tree fell on the garage",
    amountCents: 50_000,
    incidentOn: "2026-07-30",
    incidentPlace: "  14 Puddle Lane, Drizzleton  ",
    cause: "storm",
  };

  it("takes the three facts with today's fields, trimmed", () => {
    expect(readIncidentClaim(body, today)).toEqual({
      ok: true,
      claim: {
        policyNumber: "RD-00000001",
        description: "A tree fell on the garage",
        amountCents: 50_000,
        incident: { incidentOn: "2026-07-30", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm" },
      },
    });
    expect(readIncidentClaim({ ...body, incidentOn: today }, today).ok).toBe(true);
    for (const cause of CAUSES) expect(readIncidentClaim({ ...body, cause }, today).ok).toBe(true);
  });

  it.each(["incidentOn", "incidentPlace", "cause"])("requires %s", (field) => {
    const without: Record<string, unknown> = { ...body };
    delete without[field];
    expect(readIncidentClaim(without, today)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field } } } });
  });

  it.each([
    ["a day after today", { incidentOn: "2026-08-03" }, "incidentOn"],
    ["a day before 2000", { incidentOn: "1999-12-31" }, "incidentOn"],
    ["not a day", { incidentOn: "30/07/2026" }, "incidentOn"],
    ["a day that does not exist", { incidentOn: "2026-02-30" }, "incidentOn"],
    ["a place of only spaces", { incidentPlace: "   " }, "incidentPlace"],
    ["a place of 201 umbrellas", { incidentPlace: "\u{1F302}".repeat(201) }, "incidentPlace"],
    ["a place with a null character", { incidentPlace: "Made-up\u0000place" }, "incidentPlace"],
    ["a cause not in the list", { cause: "hail" }, "cause"],
    ["a null cause", { cause: null }, "cause"],
  ])("refuses %s, naming it", (_name, change, field) => {
    expect(readIncidentClaim({ ...body, ...change }, today)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });

  it("keeps a place of exactly 200 code points, counted like PostgreSQL", () => {
    expect(readIncidentClaim({ ...body, incidentPlace: "\u{1F302}".repeat(200) }, today).ok).toBe(true);
  });

  it("says which fact is wrong in words", () => {
    expect(readIncidentClaim({ ...body, cause: "hail" }, today)).toMatchObject({ ok: false, answer: { body: { error: { message: "Choose a cause from the list." } } } });
    expect(readIncidentClaim({ ...body, incidentPlace: "Made-up\u0000place" }, today)).toMatchObject({
      ok: false,
      answer: { body: { error: { message: "Remove the null character from this text." } } },
    });
  });

  it("leaves readNewClaim as it was: the facts are dropped there", () => {
    expect(readNewClaim(body)).toEqual({ ok: true, claim: { policyNumber: "RD-00000001", description: "A tree fell on the garage", amountCents: 50_000 } });
  });
});

describe("answerIncidentFiling", () => {
  const today = () => new Date("2026-08-01T23:30:00-05:00");
  const facts = { incidentOn: "2026-07-30", incidentPlace: "Rainport ferry terminal", cause: "travel_disruption" as const };
  const body = { policyNumber: "RD-00000001", description: "The ferry did not sail", amountCents: 50_000, ...facts };

  it("files with the facts, reported today in UTC, by the person", async () => {
    const { store } = memoryStore([]);
    expect((await answerIncidentFiling("riley@example.com", "2", body, { find, store }, today)).status).toBe(201);
    expect(store.file).toHaveBeenCalledWith(
      2,
      { policyNumber: "RD-00000001", description: "The ferry did not sail", amountCents: 50_000, incident: facts },
      "2026-08-02",
      "riley@example.com",
      { kind: "person", personId: 2 },
    );
  });

  it("refuses a day after today in UTC, and files nothing", async () => {
    const { store } = memoryStore([]);
    expect(await answerIncidentFiling("riley@example.com", "2", { ...body, incidentOn: "2026-08-03" }, { find, store }, today)).toMatchObject({
      status: 400,
      body: { error: { field: "incidentOn" } },
    });
    expect((await answerIncidentFiling("riley@example.com", "2", { ...body, incidentOn: "2026-08-02" }, { find, store }, today)).status).toBe(201);
  });

  it("checks the organisation and the role before the body, as a filing does", async () => {
    const { store } = memoryStore([]);
    expect((await answerIncidentFiling("riley@example.com", "1", body, { find, store }, today)).status).toBe(404);
    expect((await answerIncidentFiling("drew@example.com", "2", "made up", { find, store }, today)).status).toBe(403);
    expect(store.file).not.toHaveBeenCalled();
  });

  it("answers 422 for a policy the organisation does not have", async () => {
    const { store } = memoryStore([]);
    expect(await answerIncidentFiling("riley@example.com", "2", { ...body, policyNumber: "RD-99999999" }, { find, store }, today)).toMatchObject({
      status: 422,
      body: { error: { code: "unknown_policy" } },
    });
  });
});

describe("readDecision", () => {
  it("takes a version of the incident facts with or without a note", () => {
    expect(readDecision({ detailsVersion: 3 })).toEqual({ ok: true, note: null, detailsVersion: 3 });
    expect(readDecision({ note: "Made up", detailsVersion: 1 })).toEqual({ ok: true, note: "Made up", detailsVersion: 1 });
    expect(readDecision({ detailsVersion: 2_147_483_647 }).ok).toBe(true);
  });

  it.each([0, 1.5, -1, "2", null, 2_147_483_648])("refuses the version %j, naming it", (detailsVersion) => {
    expect(readDecision({ detailsVersion })).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "detailsVersion" } } } });
  });
});

describe("answerDecision with a version", () => {
  const today = () => new Date("2026-08-02T10:00:00Z");
  const unchanged = (claim: Claim | undefined) => {
    const { store } = memoryStore([]);
    return { ...store, decide: vi.fn(async () => undefined), find: vi.fn(async () => claim) };
  };

  it("passes the version to the store", async () => {
    const { store } = memoryStore([claimOf(1, "2026-07-10")]);
    await answerDecision("riley@example.com", "2", "1", "approved", { detailsVersion: 1 }, { find, store }, today);
    expect(store.decide).toHaveBeenCalledWith(2, 1, { status: "approved", note: null, detailsVersion: 1 }, "riley@example.com", "2026-08-02", { kind: "person", personId: 2 });
  });

  it("answers 409 details_changed for another version, after a decided claim and before the person's own claim", async () => {
    const stale = { ...claimOf(1, "2026-07-10"), detailsVersion: 2 };
    expect(await answerDecision("riley@example.com", "2", "1", "approved", { detailsVersion: 1 }, { find, store: unchanged(stale) }, today)).toEqual({
      status: 409,
      body: { error: { code: "details_changed", message: "Someone changed the details of this claim first. Reload it to see them." } },
    });
    const decided = { ...stale, status: "approved" as const };
    expect(await answerDecision("riley@example.com", "2", "1", "approved", { detailsVersion: 1 }, { find, store: unchanged(decided) }, today)).toMatchObject({
      body: { error: { code: "already_decided" } },
    });
    const own = { ...stale, filedById: 2 };
    expect(await answerDecision("riley@example.com", "2", "1", "approved", { detailsVersion: 1 }, { find, store: unchanged(own) }, today)).toMatchObject({
      body: { error: { code: "details_changed" } },
    });
  });

  it("never answers details_changed without a version, or with the version the claim has", async () => {
    const stale = { ...claimOf(1, "2026-07-10"), detailsVersion: 2, filedById: 2 };
    expect(await answerDecision("riley@example.com", "2", "1", "approved", {}, { find, store: unchanged(stale) }, today)).toMatchObject({ body: { error: { code: "own_claim" } } });
    expect(await answerDecision("riley@example.com", "2", "1", "approved", { detailsVersion: 2 }, { find, store: unchanged(stale) }, today)).toMatchObject({
      body: { error: { code: "own_claim" } },
    });
  });
});
