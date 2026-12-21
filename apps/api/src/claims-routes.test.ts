import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { createAttemptLimiter } from "./auth/attempts.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./auth/local-cognito.js";
import { createAuthRoutes } from "./auth/routes.js";
import { createTokenChecks } from "./auth/token-checks.js";
import type { Claim, ClaimStore } from "./claims.js";
import type { FindOrganisation } from "./organisations.js";

/** Jordan is in organisation 1, Riley in organisation 2. */
const findOrganisation: FindOrganisation = async (email) =>
  ({ "jordan@example.com": { id: 1, name: "Umbrella & Sons" }, "riley@example.com": { id: 2, name: "Puddle Mutual" } })[email];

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
};

/** One claim in organisation 1, and filing works on its policy only. */
function oneClaim(): ClaimStore {
  return {
    list: vi.fn(async (tenant: number) => (tenant === 1 ? [CLAIM] : [])),
    find: vi.fn(async (tenant: number, id: number) => (tenant === 1 && id === CLAIM.id ? CLAIM : undefined)),
    file: vi.fn(async (tenant: number, input: { policyNumber: string; description: string; amountCents: number }, reportedOn: string) =>
      tenant === 1 && input.policyNumber === CLAIM.policyNumber ? { ...CLAIM, ...input, id: 501, reportedOn, channel: "web" } : undefined,
    ),
  };
}

function appWith(claims: ClaimStore = oneClaim()) {
  const local = createLocalCognito({});
  const auth = createAuthRoutes({
    provider: local.provider,
    checks: createTokenChecks(local.pool, local.keys),
    secureCookies: false,
    perEmail: createAttemptLimiter({ limit: 2, windowMs: 60_000 }),
    findOrganisation,
  });
  const organisations = { find: findOrganisation, loadOverview: async () => ({ companies: [], latestClaims: [] }) };
  return createApp({ checkDatabase: async () => true, loadOverview: async () => ({ companies: [], latestClaims: [] }), auth, organisations, claims });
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
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: [CLAIM], nextCursor: null }]);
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
    expect([res.status, res.body]).toEqual([201, expect.objectContaining({ ...NEW, id: 501, status: "open", channel: "web" })]);
    expect(claims.file).toHaveBeenCalledWith(1, NEW, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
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
    const out: ClaimStore = { list: () => Promise.reject(new Error("made up")), find: () => Promise.reject(new Error("made up")), file: () => Promise.reject(new Error("made up")) };
    const app = appWith(out);
    const { cookie, csrf } = await signIn(app);
    for (const res of [
      await request(app).get(LIST).set("Cookie", cookie),
      await request(app).get(`${LIST}/4`).set("Cookie", cookie),
      await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(NEW),
    ]) {
      expect(res.status).toBe(503);
      expectErrorShape(res.body, "unavailable");
    }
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
