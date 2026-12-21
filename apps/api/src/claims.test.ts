import { describe, expect, it, vi } from "vitest";
import {
  type Answer,
  answerClaim,
  answerClaimList,
  answerDecision,
  answerFiling,
  type Claim,
  type ClaimPage,
  type ClaimStore,
  createClaimStore,
  type Decision,
  decodeCursor,
  encodeCursor,
  type ListRequest,
  readDecisionNote,
  readListQuery,
  readNewClaim,
} from "./claims.js";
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
    list: vi.fn(async (tenant: number, { status, after, limit }: ListRequest) =>
      stored
        .filter((row) => row.tenant === tenant && (status === null || row.claim.status === status) && isAfter(row.claim, after))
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
  };
  return { store, stored };
}

describe("readListQuery", () => {
  it("gives every claim, 20 at a time, from the start", () => {
    expect(readListQuery({})).toEqual({ ok: true, request: { status: null, after: undefined, limit: 20 } });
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
  ])("refuses a wrong %s and names it", (field, query) => {
    const read = readListQuery(query);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.answer).toMatchObject({ status: 400, body: { error: { code: "bad_request", field } } });
  });

  it("takes a cursor only with the filter it was made with", () => {
    const cursor = encodeCursor({ reportedOn: "2026-07-12", id: 7, status: "open" });
    expect(readListQuery({ status: "open", cursor })).toMatchObject({ ok: true, request: { after: { reportedOn: "2026-07-12", id: 7 } } });
    for (const query of [{ cursor }, { status: "approved", cursor }]) {
      expect(readListQuery(query)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "cursor" } } } });
    }
  });
});

describe("the cursor", () => {
  it("comes back as it was", () => {
    const cursor = { reportedOn: "2026-07-12", id: 7, status: null };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    ["text that is not base64url", "a+b/"],
    ["JSON of another shape", Buffer.from('{"r":"2026-07-12"}').toString("base64url")],
    ["a day that is not one", Buffer.from('{"r":"2026-13-40","i":1,"s":null}').toString("base64url")],
    ["an id that is too big", Buffer.from('{"r":"2026-07-12","i":2147483648,"s":null}').toString("base64url")],
    ["no JSON", Buffer.from("made up").toString("base64url")],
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
    expect(store.file).toHaveBeenCalledWith(2, body, "2026-08-02", "riley@example.com");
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

describe("readDecisionNote", () => {
  it("takes a note, trimmed, and no note from a missing body, a missing note or one of only spaces", () => {
    expect(readDecisionNote({ note: "  Made-up roofer's quote checks out.  " })).toEqual({ ok: true, note: "Made-up roofer's quote checks out." });
    for (const body of [undefined, {}, { note: "" }, { note: "   " }]) expect(readDecisionNote(body)).toEqual({ ok: true, note: null });
  });

  it("refuses a note with a null character, which PostgreSQL cannot keep, naming the note", () => {
    expect(readDecisionNote({ note: "Made-up\u0000note" })).toMatchObject({
      ok: false,
      answer: { status: 400, body: { error: { code: "bad_request", field: "note", message: "Remove the null character from this text." } } },
    });
  });

  it("refuses a field it does not know, such as a misspelt note, without naming an input", () => {
    for (const body of [{ decisionNote: "Made up" }, { note: "Made up", status: "approved" }]) {
      const read = readDecisionNote(body);
      expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request" } } } });
      if (!read.ok) expect(read.answer.body.error.field).toBeUndefined();
    }
  });

  it("takes a note of 1,000 characters and refuses a longer one, naming the note", () => {
    expect(readDecisionNote({ note: "x".repeat(1_000) }).ok).toBe(true);
    // Counted in code points like PostgreSQL's char_length: an umbrella emoji is one character, though two UTF-16 units.
    expect(readDecisionNote({ note: `${"x".repeat(999)}\u{1F302}` }).ok).toBe(true);
    expect(readDecisionNote({ note: `${"x".repeat(1_000)}\u{1F302}` })).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "note" } } } });
    for (const body of [{ note: "x".repeat(1_001) }, { note: 7 }, "made up", []]) {
      expect(readDecisionNote(body)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field: "note" } } } });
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
    expect(store.decide).toHaveBeenCalledWith(2, Number(claim), { status, note }, "riley@example.com", "2026-08-02");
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
    const store: ClaimStore = { list: vi.fn(), file: vi.fn(), decide: vi.fn(async () => undefined), find: vi.fn(async () => claim) };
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

describe("createClaimStore", () => {
  const row = { ...claimOf(4, "2026-07-12"), status: "in review" };

  function recording(rows: unknown[] = [row]) {
    const asked: { sql: string; values: unknown[] | undefined }[] = [];
    const store = createClaimStore(async (sql, values) => {
      asked.push({ sql, values });
      return { rows };
    });
    return { store, asked };
  }

  it("asks for one organisation's claims, newest first, with every value as a parameter", async () => {
    const { store, asked } = recording();
    expect(await store.list(2, { status: "in review", after: { reportedOn: "2026-07-20", id: 9, status: "in review" }, limit: 6 })).toEqual([row]);
    expect(asked[0]?.values).toEqual([2, "in review", "2026-07-20", 9, 6]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1");
    expect(asked[0]?.sql).toContain("ORDER BY claims.reported_on DESC, claims.id DESC");
  });

  it("asks without a filter or a cursor with empty values", async () => {
    const { store, asked } = recording();
    await store.list(2, { status: null, after: undefined, limit: 21 });
    expect(asked[0]?.values).toEqual([2, null, null, null, 21]);
  });

  it("finds a claim only inside the organisation", async () => {
    const { store, asked } = recording([]);
    expect(await store.find(2, 4)).toBeUndefined();
    expect(asked[0]?.values).toEqual([2, 4]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
  });

  it("files on a policy of the organisation, looked up by its number, by a person of the organisation", async () => {
    const { store, asked } = recording();
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", " Riley@Example.com ");
    expect(asked[0]?.values).toEqual([2, "RD-00000004", "Made up", 100, "2026-08-02", "riley@example.com"]);
    expect(asked[0]?.sql).toContain("WHERE policies.tenant_id = $1 AND policies.policy_number = $2");
    expect(asked[0]?.sql).toContain("JOIN people ON people.tenant_id = policies.tenant_id AND people.email = $6");
    expect(asked[0]?.sql).toContain("filed_by)");
    expect(asked[0]?.sql).toContain("'web', people.id");
  });

  it("decides one undecided claim of the organisation in one statement, by a person of the organisation", async () => {
    const { store, asked } = recording([]);
    expect(await store.decide(2, 4, { status: "approved", note: null }, " Riley@Example.com ", "2026-08-02")).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([2, 4, "approved", null, "2026-08-02", "riley@example.com"]);
    expect(asked[0]?.sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')");
    expect(asked[0]?.sql).toContain("AND people.tenant_id = $1 AND people.email = $6");
    expect(asked[0]?.sql).toContain("AND claims.filed_by IS DISTINCT FROM people.id");
  });

  it("names who decided, from the organisation's own people", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    expect(asked[0]?.sql).toContain("LEFT JOIN people AS deciders ON deciders.tenant_id = claims.tenant_id AND deciders.id = claims.decided_by");
  });

  it("names who filed, from the organisation's own people, in every answer", async () => {
    const { store, asked } = recording();
    await store.find(2, 4);
    await store.list(2, { status: null, after: undefined, limit: 21 });
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02", "riley@example.com");
    await store.decide(2, 4, { status: "approved", note: null }, "riley@example.com", "2026-08-02");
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
});
