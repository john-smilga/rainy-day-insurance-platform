import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { createAttemptLimiter } from "./auth/attempts.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./auth/local-cognito.js";
import { createAuthRoutes } from "./auth/routes.js";
import { createTokenChecks } from "./auth/token-checks.js";
import type { Assignment, Claim, ClaimStore, Owner } from "./claims.js";
import type { HistoryStore } from "./history.js";
import { currentRequestId } from "./log.js";
import type { FindOrganisation, Membership } from "./organisations.js";

const UMBRELLA = { id: 1, name: "Umbrella & Sons" };

/** Jordan (manager), Avery (handler) and Quinn (admin) are in organisation 1, Riley (manager) in organisation 2. */
const MEMBERS: Record<string, Membership> = {
  "jordan@example.com": { ...UMBRELLA, role: "manager", personId: 1 },
  "avery@example.com": { ...UMBRELLA, role: "handler", personId: 3 },
  "quinn@example.com": { ...UMBRELLA, role: "admin", personId: 5 },
  "riley@example.com": { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 },
};
const findOrganisation: FindOrganisation = async (email) => MEMBERS[email];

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
  filedBy: "Avery Made-up",
  filedById: 3,
  owner: null,
  ownerId: null,
  assignedBy: null,
  assignedOn: null,
};

/** Claim 6 of organisation 1, approved by Jordan, and owned by Morgan since Jordan gave it to Morgan. */
const DECIDED: Claim = {
  ...CLAIM,
  id: 6,
  status: "approved",
  decidedOn: "2026-07-20",
  decidedBy: "Jordan Made-up",
  decisionNote: "The made-up vet bill checks out.",
  owner: "Morgan Made-up",
  ownerId: 4,
  assignedBy: "Jordan Made-up",
  assignedOn: "2026-07-21",
};

/** The people of organisation 1 who may own claims. */
const OWNERS: Owner[] = [
  { id: 3, name: "Avery Made-up", role: "handler" },
  { id: 4, name: "Morgan Made-up", role: "adjuster" },
];

/** Claim 7 of organisation 1, open, filed by Jordan. */
const JORDANS: Claim = { ...CLAIM, id: 7, filedBy: "Jordan Made-up", filedById: 1 };

/** The names of the people the fake store knows, by email. */
const NAMES: Record<string, string> = { "jordan@example.com": "Jordan Made-up", "riley@example.com": "Riley Made-up", "avery@example.com": "Avery Made-up" };

/**
 * Two open claims and one decided claim in organisation 1, and filing works on its policy only, filed by the given
 * person. Only claim 4 can be decided: claim 7 is Jordan's own, which the statement refuses. Only claim 4 can be taken
 * or assigned, as nobody owns it; claim 6 is Morgan's.
 */
function oneClaim(): ClaimStore {
  const claims = [CLAIM, DECIDED, JORDANS];
  return {
    list: vi.fn(async (tenant: number) => (tenant === 1 ? claims : [])),
    find: vi.fn(async (tenant: number, id: number) => (tenant === 1 ? claims.find((claim) => claim.id === id) : undefined)),
    file: vi.fn(async (tenant: number, input: { policyNumber: string; description: string; amountCents: number }, reportedOn: string, email: string) =>
      tenant === 1 && input.policyNumber === CLAIM.policyNumber ? { ...CLAIM, ...input, id: 501, reportedOn, channel: "web", filedBy: NAMES[email] ?? null, filedById: MEMBERS[email]?.personId ?? null } : undefined,
    ),
    decide: vi.fn(async (tenant: number, id: number, { status, note }: { status: "approved" | "rejected"; note: string | null }, _email: string, decidedOn: string) =>
      tenant === 1 && id === CLAIM.id ? { ...CLAIM, status, decidedOn, decidedBy: "Jordan Made-up", decisionNote: note } : undefined,
    ),
    owners: vi.fn(async (tenant: number) => (tenant === 1 ? OWNERS : [])),
    findOwner: vi.fn(async (tenant: number, id: number) => (tenant === 1 ? OWNERS.find((owner) => owner.id === id) : undefined)),
    take: vi.fn(async (tenant: number, id: number, email: string) => {
      const personId = MEMBERS[email]?.personId;
      if (tenant !== 1 || id !== CLAIM.id || personId === undefined) return undefined;
      return { ...CLAIM, owner: NAMES[email] ?? null, ownerId: personId, assignedBy: NAMES[email] ?? null, assignedOn: "2026-12-20" };
    }),
    assign: vi.fn(async (tenant: number, id: number, { ownerId, currentOwnerId }: Assignment, email: string) => {
      if (tenant !== 1 || id !== CLAIM.id || currentOwnerId !== null) return undefined;
      if (ownerId !== null && !OWNERS.some((owner) => owner.id === ownerId)) return undefined;
      const owner = OWNERS.find((item) => item.id === ownerId);
      return { ...CLAIM, owner: owner?.name ?? null, ownerId, assignedBy: NAMES[email] ?? null, assignedOn: "2026-12-20" };
    }),
  };
}

function appWith(claims: ClaimStore = oneClaim(), history?: HistoryStore) {
  const local = createLocalCognito({});
  const auth = createAuthRoutes({
    provider: local.provider,
    checks: createTokenChecks(local.pool, local.keys),
    secureCookies: false,
    perEmail: createAttemptLimiter({ limit: 2, windowMs: 60_000 }),
    findOrganisation,
  });
  const organisations = { find: findOrganisation, loadOverview: async () => ({ companies: [], latestClaims: [] }) };
  return createApp({ checkDatabase: async () => true, loadOverview: async () => ({ companies: [], latestClaims: [] }), auth, organisations, claims, history });
}

/** Signs in, and gives the cookies to send and the CSRF token. */
async function signIn(app: ReturnType<typeof appWith>, email = "jordan@example.com") {
  const res = await request(app).post("/api/v1/auth/sign-in").send({ email, password: LOCAL_PASSWORD });
  const header: unknown = res.headers["set-cookie"];
  const pairs = (Array.isArray(header) ? header.map(String) : []).map((line) => line.split(";")[0] ?? "");
  const csrf = pairs.find((pair) => pair.startsWith("rainy_day_csrf="))?.slice("rainy_day_csrf=".length) ?? "";
  return { cookie: pairs.join("; "), csrf };
}

const LIST = "/api/v1/organisations/1/claims";
const OWNER_LIST = "/api/v1/organisations/1/claim-owners";
const NEW = { policyNumber: "RD-00000004", description: "The cat slipped on wet tiles", amountCents: 9_900 };

/** Every /api/v1 error is one object with a code and a message, and a field only where it says which input. */
function expectErrorShape(body: unknown, code: string) {
  expect(body).toMatchObject({ error: { code, message: expect.any(String) } });
  expect(Object.keys(Object(body))).toEqual(["error"]);
}

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => vi.restoreAllMocks());

describe("the claim routes", () => {
  it.each([
    ["get", LIST],
    ["get", `${LIST}/4`],
  ] as const)("answer 401 at %s %s without a sign-in, never kept", async (method, path) => {
    const res = await request(appWith())[method](path);
    expect([res.status, res.headers["cache-control"]]).toEqual([401, "no-store"]);
    expectErrorShape(res.body, "not_signed_in");
  });

  it("lists the claims of the person's organisation, never kept", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const res = await request(app).get(LIST).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: [CLAIM, DECIDED, JORDANS], nextCursor: null, owner: null }]);
  });

  it("names who decided a claim and their note, in the list and the detail", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const list = await request(app).get(LIST).set("Cookie", cookie);
    const detail = await request(app).get(`${LIST}/6`).set("Cookie", cookie);
    for (const claim of [list.body.data[1], detail.body]) {
      expect(claim).toMatchObject({ decidedBy: "Jordan Made-up", decisionNote: "The made-up vet bill checks out." });
    }
    expect(list.body.data[0]).toMatchObject({ decidedBy: null, decisionNote: null });
  });

  it("names who filed a claim, in the list and the detail", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const list = await request(app).get(LIST).set("Cookie", cookie);
    const detail = await request(app).get(`${LIST}/4`).set("Cookie", cookie);
    expect([list.body.data[0].filedBy, detail.body.filedBy]).toEqual(["Avery Made-up", "Avery Made-up"]);
    expect([list.body.data[0].filedById, detail.body.filedById]).toEqual([3, 3]);
  });

  it("names the wrong input of a list", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const res = await request(app).get(`${LIST}?limit=0`).set("Cookie", cookie);
    expect([res.status, res.body]).toEqual([400, { error: { code: "bad_request", field: "limit", message: expect.any(String) } }]);
  });

  it("gives one claim, and 404 for a claim or an organisation that is not the person's", async () => {
    const app = appWith();
    const jordan = await signIn(app);
    const riley = await signIn(app, "riley@example.com");
    expect((await request(app).get(`${LIST}/4`).set("Cookie", jordan.cookie)).body).toEqual(CLAIM);
    for (const [path, cookie] of [
      [`${LIST}/4`, riley.cookie],
      ["/api/v1/organisations/2/claims/4", jordan.cookie],
      [`${LIST}/5`, jordan.cookie],
    ] as const) {
      const res = await request(app).get(path).set("Cookie", cookie);
      expect(res.status).toBe(404);
      expectErrorShape(res.body, "not_found");
    }
  });

  it("files a claim and answers 201 with it", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(NEW);
    expect([res.status, res.body]).toEqual([201, expect.objectContaining({ ...NEW, id: 501, status: "open", channel: "web", filedBy: "Jordan Made-up" })]);
    expect(claims.file).toHaveBeenCalledWith(1, NEW, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), "jordan@example.com", { kind: "person", personId: 1 });
  });

  it.each([
    ["of the same organisation", "avery@example.com", "Avery Example", 3],
    ["of another organisation", "riley@example.com", "Riley Example", 2],
  ])("files as the signed-in person even when the body names another person %s", async (_name, email, name, id) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app)
      .post(LIST)
      .set("Cookie", cookie)
      .set("X-CSRF-Token", csrf)
      .send({ ...NEW, filedBy: name, filedById: id, email });
    expect([res.status, res.body.filedBy]).toEqual([201, "Jordan Made-up"]);
    expect(claims.file).toHaveBeenCalledTimes(1);
    expect(claims.file).toHaveBeenCalledWith(1, NEW, expect.any(String), "jordan@example.com", { kind: "person", personId: 1 });
  });

  it("refuses a filing without the CSRF token, and stores nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie } = await signIn(app);
    const res = await request(app).post(LIST).set("Cookie", cookie).send(NEW);
    expect(res.status).toBe(403);
    expectErrorShape(res.body, "csrf_failed");
    expect(claims.file).not.toHaveBeenCalled();
  });

  it.each([
    ["approve", "approved", { note: "The made-up vet bill checks out." }, "The made-up vet bill checks out."],
    ["reject", "rejected", undefined, null],
  ] as const)("%s a claim and answers 200 with it, never kept", async (action, status, body, note) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/${action}`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toMatchObject({ id: 4, status, decidedBy: "Jordan Made-up", decisionNote: note, decidedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(claims.decide).toHaveBeenCalledWith(1, 4, { status, note }, "jordan@example.com", res.body.decidedOn, { kind: "person", personId: 1 });
  });

  it.each(["approve", "reject"])("refuses to %s without the CSRF token, before the sign-in, and decides nothing", async (action) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie } = await signIn(app);
    for (const res of [await request(app).post(`${LIST}/4/${action}`).set("Cookie", cookie), await request(app).post(`${LIST}/4/${action}`)]) {
      expect(res.status).toBe(403);
      expectErrorShape(res.body, "csrf_failed");
    }
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("answers 409 for a claim that was decided already", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/6/reject`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect(res.status).toBe(409);
    expectErrorShape(res.body, "already_decided");
  });

  it("answers 404 for a claim or an organisation that is not the person's", async () => {
    const app = appWith();
    const jordan = await signIn(app);
    const riley = await signIn(app, "riley@example.com");
    for (const [path, { cookie, csrf }] of [
      [`${LIST}/4/approve`, riley],
      ["/api/v1/organisations/2/claims/4/approve", jordan],
      [`${LIST}/5/approve`, jordan],
    ] as const) {
      const res = await request(app).post(path).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
      expect(res.status).toBe(404);
      expectErrorShape(res.body, "not_found");
    }
  });

  it.each([
    ["plain text", "text/plain", "Made-up note"],
    ["a form", "application/x-www-form-urlencoded", "note=Made-up+note"],
  ])("answers 415 to a decision with %s as its body, and decides nothing", async (_name, type, body) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", type).send(body);
    expect(res.status).toBe(415);
    expectErrorShape(res.body, "unsupported_body");
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("takes a decision with an empty body, of any type or none", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const bare = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf);
    const emptyText = await request(app).post(`${LIST}/4/reject`).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", "text/plain").send("");
    expect([bare.status, emptyText.status]).toEqual([200, 200]);
    expect(claims.decide).toHaveBeenCalledTimes(2);
  });

  it("answers 400 for a note with a null character, naming the note, and decides nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ note: "Made-up\u0000note" });
    expect([res.status, res.body.error.code, res.body.error.field]).toEqual([400, "bad_request", "note"]);
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("answers 400 for a filing with a null character, naming the input, and stores nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    for (const [field, change] of [
      ["description", { description: "Made-up\u0000flood" }],
      ["policyNumber", { policyNumber: "RD-0000\u00000004" }],
    ] as const) {
      const res = await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...NEW, ...change });
      expect([res.status, res.body.error.code, res.body.error.field]).toEqual([400, "bad_request", field]);
    }
    expect(claims.file).not.toHaveBeenCalled();
  });

  it("answers 400 for a field it does not know, and decides nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ decisionNote: "Made-up note" });
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "bad_request");
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("answers 400 for a note that is too long, naming the note", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ note: "x".repeat(1_001) });
    expect([res.status, res.body.error.code, res.body.error.field]).toEqual([400, "bad_request", "note"]);
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("answers 422 for a policy of another organisation", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "riley@example.com");
    const res = await request(app).post("/api/v1/organisations/2/claims").set("Cookie", cookie).set("X-CSRF-Token", csrf).send(NEW);
    expect([res.status, res.body.error.code, res.body.error.field]).toEqual([422, "unknown_policy", "policyNumber"]);
  });

  it.each([
    ["JSON that is broken", "application/json", '{"policyNumber": made-up'],
    ["a form instead of JSON", "application/x-www-form-urlencoded", "policyNumber=RD-00000004"],
    ["a body that is too big", "application/json", JSON.stringify({ ...NEW, description: "x".repeat(20_000) })],
  ])("answers a filing with %s in the error shape", async (_name, type, body) => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", type).send(body);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expectErrorShape(res.body, "bad_request");
  });

  it("answers 503 when the database is out", async () => {
    const fail = () => Promise.reject(new Error("made up"));
    const out: ClaimStore = { list: fail, find: fail, file: fail, decide: fail, owners: fail, findOwner: fail, take: fail, assign: fail };
    const app = appWith(out);
    const { cookie, csrf } = await signIn(app);
    for (const res of [
      await request(app).get(LIST).set("Cookie", cookie),
      await request(app).get(`${LIST}/4`).set("Cookie", cookie),
      await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(NEW),
      await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({}),
      await request(app).get(OWNER_LIST).set("Cookie", cookie),
      await request(app).post(`${LIST}/4/assign`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 3, currentOwnerId: null }),
    ]) {
      expect(res.status).toBe(503);
      expectErrorShape(res.body, "unavailable");
    }
  });
});

describe("the roles on the claim routes", () => {
  const exactly = (code: string, message: string) => ({ error: { code, message } });

  it("refuses a filing by an admin with 403 not_permitted, in exactly the error shape, even with a body that is not valid", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "quinn@example.com");
    for (const body of [NEW, { ...NEW, description: "" }]) {
      const res = await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
      expect([res.status, res.body]).toEqual([403, exactly("not_permitted", "Your role does not allow this.")]);
    }
    expect(claims.file).not.toHaveBeenCalled();
  });

  it.each([
    ["a handler", "avery@example.com"],
    ["an admin", "quinn@example.com"],
  ])("refuses a decision by %s with 403 not_permitted, and decides nothing", async (_name, email) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, email);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect([res.status, res.body]).toEqual([403, exactly("not_permitted", "Your role does not allow this.")]);
    expect(claims.decide).not.toHaveBeenCalled();
    expect(claims.find).not.toHaveBeenCalled();
  });

  it("refuses a decision on the person's own claim with 403 own_claim, in exactly the error shape", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/7/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect([res.status, res.body]).toEqual([403, exactly("own_claim", "You filed this claim, so someone else must decide it.")]);
  });

  it("answers an admin without the CSRF token with 403 csrf_failed, as anyone", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie } = await signIn(app, "quinn@example.com");
    for (const path of [LIST, `${LIST}/4/approve`]) {
      const res = await request(app).post(path).set("Cookie", cookie).send(NEW);
      expect(res.status).toBe(403);
      expectErrorShape(res.body, "csrf_failed");
    }
    expect(claims.file).not.toHaveBeenCalled();
    expect(claims.decide).not.toHaveBeenCalled();
  });

  it("answers an admin's broken JSON with 400 from the body parser, as anyone, and calls no store", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "quinn@example.com");
    for (const path of [LIST, `${LIST}/4/approve`]) {
      const res = await request(app).post(path).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", "application/json").send('{"note": made-up');
      expect(res.status).toBe(400);
      expectErrorShape(res.body, "bad_request");
    }
    for (const method of [claims.list, claims.find, claims.file, claims.decide]) expect(method).not.toHaveBeenCalled();
  });
});

describe("the owner routes", () => {
  it("lists who may own claims for a manager, without emails, never kept", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const res = await request(app).get(OWNER_LIST).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: OWNERS }]);
  });

  it("lets a handler take a claim nobody owns, as the signed-in person, never kept", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(`${LIST}/4/take`).set("Cookie", cookie).set("X-CSRF-Token", csrf);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toMatchObject({ id: 4, owner: "Avery Made-up", ownerId: 3, assignedBy: "Avery Made-up" });
    expect(claims.take).toHaveBeenCalledWith(1, 4, "avery@example.com", ["handler", "adjuster"], { kind: "person", personId: 3 });
  });

  it("lets a manager assign and unassign a claim", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/assign`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 4, currentOwnerId: null });
    expect([res.status, res.body.owner, res.body.ownerId, res.body.assignedBy]).toEqual([200, "Morgan Made-up", 4, "Jordan Made-up"]);
    expect(claims.assign).toHaveBeenCalledWith(1, 4, { ownerId: 4, currentOwnerId: null }, "jordan@example.com", ["handler", "adjuster"], { kind: "person", personId: 1 });
  });

  it.each([
    ["take", undefined],
    ["assign", { ownerId: 3, currentOwnerId: null }],
  ])("refuses to %s without the CSRF token, and changes nothing", async (action, body) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie } = await signIn(app, action === "take" ? "avery@example.com" : "jordan@example.com");
    const res = await request(app).post(`${LIST}/4/${action}`).set("Cookie", cookie).send(body);
    expect(res.status).toBe(403);
    expectErrorShape(res.body, "csrf_failed");
    expect(claims.take).not.toHaveBeenCalled();
    expect(claims.assign).not.toHaveBeenCalled();
  });

  it.each(["take", "assign"])("answers broken JSON at %s with 400, and changes nothing", async (action) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, action === "take" ? "avery@example.com" : "jordan@example.com");
    const res = await request(app).post(`${LIST}/4/${action}`).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", "application/json").send('{"ownerId": made-up');
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "bad_request");
    expect(claims.take).not.toHaveBeenCalled();
    expect(claims.assign).not.toHaveBeenCalled();
  });

  it.each(["take", "assign"])("answers a form at %s with 415, and changes nothing", async (action) => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, action === "take" ? "avery@example.com" : "jordan@example.com");
    const res = await request(app).post(`${LIST}/4/${action}`).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("ownerId=3&currentOwnerId=");
    expect(res.status).toBe(415);
    expectErrorShape(res.body, "unsupported_body");
    expect(claims.take).not.toHaveBeenCalled();
    expect(claims.assign).not.toHaveBeenCalled();
  });

  it("refuses an owner named by a field it does not know with 400, and assigns nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/assign`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 3, currentOwnerId: null, ownerEmail: "riley@example.com" });
    expect(res.status).toBe(400);
    expectErrorShape(res.body, "bad_request");
    expect(claims.assign).not.toHaveBeenCalled();
  });

  it("answers a take of a claim someone owns with 409 owner_changed, in exactly the error shape", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(`${LIST}/6/take`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect([res.status, res.body]).toEqual([409, { error: { code: "owner_changed", message: "Someone changed the owner of this claim. Reload it to see who owns it now." } }]);
  });

  it("answers an assignment to someone who cannot own claims with 422 unknown_owner, naming the owner", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/assign`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 5, currentOwnerId: null });
    expect([res.status, res.body]).toEqual([422, { error: { code: "unknown_owner", message: "Choose a claims handler or adjuster of your organisation.", field: "ownerId" } }]);
  });

  it("answers 404 at every owner route of another organisation", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "riley@example.com");
    for (const res of [
      await request(app).get(OWNER_LIST).set("Cookie", cookie),
      await request(app).post(`${LIST}/4/assign`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 3, currentOwnerId: null }),
    ]) {
      expect(res.status).toBe(404);
      expectErrorShape(res.body, "not_found");
    }
  });
});

describe("the history route", () => {
  const HISTORY = `${LIST}/6/history`;
  /** Claim 6's history: Jordan gave it to Morgan, after the system recorded it. */
  function twoRows(): HistoryStore {
    return {
      list: vi.fn(async () => [
        { id: "12", action: "claim.owner_changed", actorType: "person" as const, actorId: 1, oldValues: { ownerId: null }, newValues: { ownerId: 4 }, occurredAt: new Date("2026-07-21T09:00:00Z") },
        { id: "11", action: "claim.recorded", actorType: "system" as const, actorId: null, oldValues: null, newValues: { status: "approved", ownerId: null, decidedById: 1 }, occurredAt: new Date("2026-07-20T09:00:00Z") },
      ]),
      names: vi.fn(async () => [
        { id: 1, name: "Jordan Made-up" },
        { id: 4, name: "Morgan Made-up" },
      ]),
    };
  }

  it("answers 401 without a sign-in, never kept, and reads nothing", async () => {
    const history = twoRows();
    const res = await request(appWith(oneClaim(), history)).get(HISTORY);
    expect([res.status, res.headers["cache-control"]]).toEqual([401, "no-store"]);
    expectErrorShape(res.body, "not_signed_in");
    expect(history.list).not.toHaveBeenCalled();
  });

  it("gives a page of the claim's history, never kept", async () => {
    const history = twoRows();
    const app = appWith(oneClaim(), history);
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(`${HISTORY}?limit=5`).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toEqual({
      data: [
        { id: "12", action: "claim.owner_changed", occurredAt: "2026-07-21T09:00:00.000Z", actor: { kind: "person", id: 1 }, before: { ownerId: null }, after: { ownerId: 4 } },
        { id: "11", action: "claim.recorded", occurredAt: "2026-07-20T09:00:00.000Z", actor: { kind: "system" }, before: null, after: { status: "approved", ownerId: null } },
      ],
      people: [
        { id: 1, name: "Jordan Made-up" },
        { id: 4, name: "Morgan Made-up" },
      ],
      nextCursor: null,
    });
    expect(history.list).toHaveBeenCalledWith(1, 6, null, 6);
  });

  it("names the wrong input in exactly the error shape", async () => {
    const app = appWith(oneClaim(), twoRows());
    const { cookie } = await signIn(app);
    for (const [query, field] of [
      ["limit=0", "limit"],
      ["cursor=made-up", "cursor"],
    ] as const) {
      const res = await request(app).get(`${HISTORY}?${query}`).set("Cookie", cookie);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: { code: "bad_request", message: expect.any(String), field } });
    }
  });

  it("answers 404 for a claim or an organisation that is not the person's", async () => {
    const history = twoRows();
    const app = appWith(oneClaim(), history);
    const jordan = await signIn(app);
    const riley = await signIn(app, "riley@example.com");
    for (const [path, cookie] of [
      [HISTORY, riley.cookie],
      ["/api/v1/organisations/2/claims/6/history", jordan.cookie],
      [`${LIST}/5/history`, jordan.cookie],
    ] as const) {
      const res = await request(app).get(path).set("Cookie", cookie);
      expect(res.status).toBe(404);
      expectErrorShape(res.body, "not_found");
    }
    expect(history.list).not.toHaveBeenCalled();
  });

  it("answers 404 where the API has no history, and 503 when the database is out", async () => {
    const without = appWith();
    const res = await request(without).get(HISTORY).set("Cookie", (await signIn(without)).cookie);
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
    const failing = appWith(oneClaim(), { list: async () => Promise.reject(new Error("made-up outage")), names: async () => [] });
    const out = await request(failing).get(HISTORY).set("Cookie", (await signIn(failing)).cookie);
    expect(out.status).toBe(503);
    expectErrorShape(out.body, "unavailable");
  });
});

describe("the error shape of /api/v1", () => {
  it("covers the sign-in, the CSRF check, the limit of tries and unknown addresses", async () => {
    const app = appWith();
    const bad = await request(app).post("/api/v1/auth/sign-in").send({ email: "made-up" });
    expect(bad.status).toBe(400);
    expectErrorShape(bad.body, "bad_request");

    const wrong = { email: "jordan@example.com", password: "made-up-wrong" };
    const refused = await request(app).post("/api/v1/auth/sign-in").send(wrong);
    expect(refused.status).toBe(401);
    expectErrorShape(refused.body, "wrong_email_or_password");
    await request(app).post("/api/v1/auth/sign-in").send(wrong);
    const limited = await request(app).post("/api/v1/auth/sign-in").send(wrong);
    expect(limited.status).toBe(429);
    expectErrorShape(limited.body, "too_many_tries");

    const { cookie } = await signIn(app, "riley@example.com");
    const csrf = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookie);
    expect(csrf.status).toBe(403);
    expectErrorShape(csrf.body, "csrf_failed");

    const unknown = await request(app).get("/api/v1/made-up");
    expect([unknown.status, unknown.headers["cache-control"]]).toEqual([404, "no-store"]);
    expectErrorShape(unknown.body, "not_found");
  });

  it("answers 404 at the claim routes when the sign-in is off", async () => {
    const app = createApp({ checkDatabase: async () => true, loadOverview: async () => ({ companies: [], latestClaims: [] }), claims: oneClaim() });
    const res = await request(app).get(LIST);
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
  });
});

describe("the request a write belongs to", () => {
  /** A store whose filing notes the request it runs in, by description. The first waits until the second has started. */
  function notingStore() {
    const claims = oneClaim();
    const noted = new Map<string, string | undefined>();
    const file = claims.file;
    let secondStarted = () => {};
    const started = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    let calls = 0;
    claims.file = vi.fn(async (...args: Parameters<ClaimStore["file"]>) => {
      calls += 1;
      if (calls === 1) await started;
      else secondStarted();
      noted.set(args[1].description, currentRequestId());
      return file(...args);
    });
    return { claims, noted };
  }

  it("is the id the answer sends back, also for two filings at once", async () => {
    const { claims, noted } = notingStore();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const descriptions = ["Made-up first filing", "Made-up second filing"];
    const answers = await Promise.all(
      descriptions.map((description) => request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...NEW, description })),
    );
    expect(answers.map((res) => res.status)).toEqual([201, 201]);
    for (const [index, res] of answers.entries()) {
      expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(noted.get(descriptions[index] ?? "")).toBe(res.headers["x-request-id"]);
    }
    expect(answers[0]?.headers["x-request-id"]).not.toBe(answers[1]?.headers["x-request-id"]);
  });
});
