import { describe, expect, it, vi } from "vitest";
import {
  type Answer,
  answerClaim,
  answerClaimList,
  answerFiling,
  type Claim,
  type ClaimPage,
  type ClaimStore,
  createClaimStore,
  decodeCursor,
  encodeCursor,
  type ListRequest,
  readListQuery,
  readNewClaim,
} from "./claims.js";
import type { FindOrganisation } from "./organisations.js";

/** Riley is in organisation 2, and nobody else is in any. */
const find: FindOrganisation = async (email) => (email === "riley@example.com" ? { id: 2, name: "Puddle Mutual" } : undefined);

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
    file: vi.fn(async (tenant: number, input: { policyNumber: string; description: string; amountCents: number }, reportedOn: string) => {
      if (input.policyNumber !== "RD-00000001") return undefined;
      const claim = { ...claimOf(stored.length + 1, reportedOn), ...input };
      stored.push({ tenant, claim });
      return claim;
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
    expect(answer).toMatchObject({ status: 201, body: { ...body, status: "open", channel: "web", reportedOn: "2026-08-02", decidedOn: null } });
    expect(stored.map((row) => row.tenant)).toEqual([2]);
    expect(store.file).toHaveBeenCalledWith(2, body, "2026-08-02");
  });

  it("answers 422 for a policy the organisation does not have", async () => {
    const { store } = memoryStore([]);
    const answer = await answerFiling("riley@example.com", "2", { ...body, policyNumber: "RD-99999999" }, { find, store }, today);
    expect(answer).toMatchObject({ status: 422, body: { error: { code: "unknown_policy", field: "policyNumber" } } });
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

  it("files on a policy of the organisation, looked up by its number", async () => {
    const { store, asked } = recording();
    await store.file(2, { policyNumber: "RD-00000004", description: "Made up", amountCents: 100 }, "2026-08-02");
    expect(asked[0]?.values).toEqual([2, "RD-00000004", "Made up", 100, "2026-08-02"]);
    expect(asked[0]?.sql).toContain("WHERE policies.tenant_id = $1 AND policies.policy_number = $2");
  });

  it("fails on a row of another shape", async () => {
    const { store } = recording([{ ...row, status: "lost" }]);
    await expect(store.find(2, 4)).rejects.toThrow();
  });
});
