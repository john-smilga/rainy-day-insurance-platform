import { inspect } from "node:util";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import type { FindOrganisation } from "../organisations.js";
import type { LoadOrganisationOverview } from "../overview.js";
import { createAttemptLimiter } from "./attempts.js";
import { type CognitoCalls, createCognitoProvider } from "./cognito.js";
import { type IdentityProvider, SignInUnavailable } from "./identity.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./local-cognito.js";
import { type AuthParts, authRoutesFor, createAuthRoutes } from "./routes.js";
import { createTokenChecks, TokenCheckUnavailable, type TokenChecks } from "./token-checks.js";

const JORDAN = { email: "jordan@example.com", password: LOCAL_PASSWORD };
/** The body of an error of /api/v1, which always has a code and a message. */
const failure = (code: string) => ({ error: { code, message: expect.any(String) } });
const overview = async () => ({ companies: [], latestClaims: [] });

/** Made-up organisations, each with one company and one claim of its own. */
const ORGANISATIONS = [
  { id: 1, name: "Umbrella & Sons" },
  { id: 2, name: "Puddle Mutual" },
];
/** Jordan is in the first organisation; Riley is in no organisation here. */
const findOrganisation: FindOrganisation = async (email) =>
  email === "jordan@example.com" ? { id: 1, name: "Umbrella & Sons", role: "manager", personId: 1 } : undefined;
const organisationOverview: LoadOrganisationOverview = async (id) => {
  const name = ORGANISATIONS.find((item) => item.id === id)?.name ?? "";
  return {
    companies: [{ name, policies: 1, claims: 1, claimedCents: 100 }],
    latestClaims: [{ id, policyNumber: `RD-${id}`, company: name, description: "Made up", status: "open", amountCents: 100, reportedOn: "2026-07-01", channel: "web", decidedOn: null }],
  };
};

/** An app with the local stand-in, which signs real tokens, and parts replaced where a test needs it. */
function appWith(change: Partial<AuthParts> = {}, wrap: (provider: IdentityProvider) => IdentityProvider = (provider) => provider) {
  const local = createLocalCognito({});
  const parts: AuthParts = { provider: wrap(local.provider), checks: createTokenChecks(local.pool, local.keys), secureCookies: true, ...change };
  const organisations = { find: parts.findOrganisation ?? findOrganisation, loadOverview: organisationOverview };
  return { app: createApp({ checkDatabase: async () => true, loadOverview: overview, auth: createAuthRoutes(parts), organisations }), local };
}

/** The cookies an answer sets, by name, with their options. */
function setCookies(res: request.Response): Record<string, string> {
  const header: unknown = res.headers["set-cookie"];
  const lines = Array.isArray(header) ? header.map(String) : [];
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line]));
}
const valueOf = (line: string | undefined) => (line ?? "").split(";")[0]?.split("=").slice(1).join("=") ?? "";

/** A browser's cookies, which follow every answer. */
function jar() {
  const kept = new Map<string, string>();
  return {
    kept,
    take(res: request.Response) {
      for (const [name, line] of Object.entries(setCookies(res))) {
        if (valueOf(line) === "") kept.delete(name);
        else kept.set(name, valueOf(line));
      }
      return res;
    },
    header: () => [...kept].map(([name, value]) => `${name}=${value}`).join("; "),
    csrf: () => kept.get("__Host-rainy_day_csrf") ?? "",
  };
}

async function signIn(app: ReturnType<typeof appWith>["app"], body: object = JORDAN) {
  const cookies = jar();
  const res = cookies.take(await request(app).post("/api/v1/auth/sign-in").send(body));
  return { res, cookies };
}

let output: string[] = [];
beforeEach(() => {
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    output.push(String(line));
    return true;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("sign-in", () => {
  it("sets the session cookies and knows the person", async () => {
    const { app } = appWith();
    const { res, cookies } = await signIn(app);
    expect([res.status, res.headers["cache-control"]]).toEqual([204, "no-store"]);
    const set = setCookies(res);
    for (const kind of ["access", "id", "refresh", "person"]) {
      expect(set[`__Host-rainy_day_${kind}`]).toMatch(/^__Host-rainy_day_\w+=[^;]+; Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax$/);
    }
    for (const kind of ["expires", "csrf"]) {
      expect(set[`__Host-rainy_day_${kind}`]).toMatch(/; Path=\/; Expires=[^;]+; Secure; SameSite=Lax$/);
    }
    expect(Number(cookies.kept.get("__Host-rainy_day_expires"))).toBeGreaterThan(Date.now() / 1000);
    expect(cookies.kept.get("__Host-rainy_day_person")).toBe("local-jordan");

    const me = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([me.status, me.body]).toEqual([200, { name: "Jordan Example", email: "jordan@example.com" }]);
  });

  it("uses plain names without Secure on a computer, which has no HTTPS", async () => {
    const { res } = await signIn(appWith({ secureCookies: false }).app);
    expect(Object.keys(setCookies(res)).sort()).toEqual(["access", "csrf", "expires", "id", "person", "refresh"].map((kind) => `rainy_day_${kind}`).sort());
    expect(Object.values(setCookies(res)).join()).not.toContain("Secure");
  });

  it("gives the same answer for a wrong password and an unknown person", async () => {
    const { app } = appWith();
    const wrong = await signIn(app, { ...JORDAN, password: "made-up-wrong" });
    const unknown = await signIn(app, { email: "nobody@example.com", password: LOCAL_PASSWORD });
    expect([wrong.res.status, wrong.res.body]).toEqual([401, failure("wrong_email_or_password")]);
    expect([unknown.res.status, unknown.res.body]).toEqual([wrong.res.status, wrong.res.body]);
    expect(setCookies(wrong.res)).toEqual({});
  });

  it("refuses a challenge such as a new password, like a wrong password", async () => {
    const calls: CognitoCalls = { initiateAuth: async () => ({ ChallengeName: "NEW_PASSWORD_REQUIRED", $metadata: {} }), revokeToken: async () => ({}) };
    const provider = createCognitoProvider({ userPoolId: "us-east-1_MadeUp", clientId: "madeupclient", clientSecret: "madeupsecret" }, calls);
    const { res } = await signIn(appWith({ provider }).app);
    expect(res.status).toBe(401);
  });

  it("answers 503 when Cognito is out", async () => {
    const provider: IdentityProvider = {
      signIn: () => Promise.reject(new SignInUnavailable("out")),
      refresh: () => Promise.reject(new SignInUnavailable("out")),
      revoke: async () => undefined,
    };
    const { res } = await signIn(appWith({ provider }).app);
    expect([res.status, res.body]).toEqual([503, failure("unavailable")]);
  });

  it.each([
    ["no email", { password: LOCAL_PASSWORD }],
    ["an email that is not one", { email: "made-up", password: LOCAL_PASSWORD }],
    ["an empty password", { ...JORDAN, password: "" }],
    ["a password that is too long", { ...JORDAN, password: "x".repeat(257) }],
    ["a password that is not text", { ...JORDAN, password: 12345 }],
  ])("refuses a body with %s", async (_name, body) => {
    expect((await signIn(appWith().app, body)).res.status).toBe(400);
  });

  it("takes only JSON, which another site cannot send without asking", async () => {
    const res = await request(appWith().app).post("/api/v1/auth/sign-in").type("form").send(JORDAN);
    expect(res.status).toBe(400);
  });

  it("limits the tries per email, from any address, and not per address", async () => {
    const { app } = appWith({ perEmail: createAttemptLimiter({ limit: 2, windowMs: 60_000 }) });
    const tryWith = (email: string) => request(app).post("/api/v1/auth/sign-in").send({ email, password: "made-up-wrong" });
    expect((await tryWith("jordan@example.com")).status).toBe(401);
    expect((await tryWith("JORDAN@example.com")).status).toBe(401);
    expect((await tryWith("jordan@example.com")).status).toBe(429);
    for (const email of ["a@example.com", "b@example.com", "c@example.com", "d@example.com"]) expect((await tryWith(email)).status).toBe(401);
  });
});

describe("me", () => {
  it("answers 401 without cookies", async () => {
    const res = await request(appWith().app).get("/api/v1/auth/me");
    expect([res.status, res.body]).toEqual([401, failure("not_signed_in")]);
  });

  it("answers 401 without setting cookies to a visitor who has none", async () => {
    const res = await request(appWith().app).get("/api/v1/auth/me");
    expect(setCookies(res)).toEqual({});
  });

  it.each([
    ["the ID token of another person", "__Host-rainy_day_id"],
    ["the access token of another person", "__Host-rainy_day_access"],
    ["the person cookie of another person", "__Host-rainy_day_person"],
  ])("answers 401 and clears the cookies with %s", async (_name, swapped) => {
    const { app } = appWith();
    const jordan = await signIn(app);
    const riley = await signIn(app, { email: "riley@example.com", password: LOCAL_PASSWORD });
    jordan.cookies.kept.set(swapped, riley.cookies.kept.get(swapped) ?? "");
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", jordan.cookies.header());
    expect([res.status, Object.keys(setCookies(res)).length]).toEqual([401, 6]);
  });

  it.each(["__Host-rainy_day_csrf", "__Host-rainy_day_refresh", "__Host-rainy_day_person"])("answers 401 to the tokens without %s, and clears them", async (missing) => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    cookies.kept.delete(missing);
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([res.status, Object.keys(setCookies(res)).length]).toEqual([401, 6]);
  });

  it("cannot be brought back by a refresh that ends after the sign-out", async () => {
    // Cognito has made the new tokens, and the answer arrives only after the sign-out.
    let finishRefresh: (() => void) | undefined;
    const { app } = appWith({}, (provider) => ({
      ...provider,
      refresh: async (token, sub) => {
        const tokens = await provider.refresh(token, sub);
        await new Promise<void>((resolve) => {
          finishRefresh = resolve;
        });
        return tokens;
      },
    }));
    const { cookies } = await signIn(app);
    const signedIn = cookies.header();
    const csrf = cookies.csrf();
    const late = request(app).post("/api/v1/auth/refresh").set("Cookie", signedIn).set("X-CSRF-Token", csrf).then((res) => res);
    await vi.waitFor(() => expect(finishRefresh).toBeDefined());
    cookies.take(await request(app).post("/api/v1/auth/sign-out").set("Cookie", signedIn).set("X-CSRF-Token", csrf));
    finishRefresh?.();
    cookies.take(await late);
    expect([...cookies.kept.keys()].sort()).toEqual(["__Host-rainy_day_access", "__Host-rainy_day_expires", "__Host-rainy_day_id"]);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header())).status).toBe(401);
  });

  it("answers 401 and clears the cookies for tokens of another key", async () => {
    const { cookies } = await signIn(appWith().app);
    const res = await request(appWith().app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([res.status, Object.keys(setCookies(res)).length]).toEqual([401, 6]);
  });

  it("keeps the session through an expiry: 401 with the cookies kept, a refresh, then the person again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      const { app } = appWith();
      const { cookies } = await signIn(app);
      vi.setSystemTime(Date.now() + 2 * 60 * 60_000);

      const expired = cookies.take(await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header()));
      expect([expired.status, setCookies(expired)]).toEqual([401, {}]);

      const refreshed = cookies.take(await request(app).post("/api/v1/auth/refresh").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf()));
      expect(refreshed.status).toBe(204);

      const me = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
      expect([me.status, me.body.name]).toEqual([200, "Jordan Example"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the session when the browser has dropped the access and ID cookies that ran out", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    for (const kind of ["access", "id", "expires"]) cookies.kept.delete(`__Host-rainy_day_${kind}`);
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([res.status, setCookies(res)]).toEqual([401, {}]);
  });

  it("answers 503 when the keys of the user pool cannot be had", async () => {
    const { app, local } = appWith();
    const { cookies } = await signIn(app);
    const checks: TokenChecks = { access: () => Promise.reject(new TokenCheckUnavailable()), id: () => Promise.reject(new TokenCheckUnavailable()) };
    const out = createApp({ checkDatabase: async () => true, loadOverview: overview, auth: createAuthRoutes({ provider: local.provider, checks, secureCookies: true }) });
    expect((await request(out).get("/api/v1/auth/me").set("Cookie", cookies.header())).status).toBe(503);
  });
});

describe("a malformed key of the user pool", () => {
  it("answers 503 to /me and keeps the cookies", async () => {
    const signer = createLocalCognito({});
    const { cookies } = await signIn(appWith({ checks: createTokenChecks(signer.pool, signer.keys) }, () => signer.provider).app);
    const access = cookies.kept.get("__Host-rainy_day_access") ?? "";
    const { kid } = JSON.parse(Buffer.from(access.split(".")[0] ?? "", "base64url").toString()) as { kid: string };
    const malformed = { keys: [{ kid, kty: "RSA", alg: "RS256", use: "sig", e: "AQAB" }] };
    const fetcher = { fetch: async () => new TextEncoder().encode(JSON.stringify(malformed)).buffer };
    const { app } = appWith({ checks: createTokenChecks(signer.pool, { fetcher }) });
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([res.status, setCookies(res)]).toEqual([503, {}]);
  });
});

describe("refresh and sign-out", () => {
  it.each([
    ["no CSRF token", () => ""],
    ["a wrong CSRF token", (csrf: string) => `${csrf.slice(0, -1)}${csrf.endsWith("A") ? "B" : "A"}`],
    ["a shorter CSRF token", (csrf: string) => csrf.slice(1)],
  ])("refuses a change with %s", async (_name, token) => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    for (const path of ["/api/v1/auth/refresh", "/api/v1/auth/sign-out"]) {
      const res = await request(app).post(path).set("Cookie", cookies.header()).set("X-CSRF-Token", token(cookies.csrf()));
      expect([res.status, setCookies(res)]).toEqual([403, {}]);
    }
  });

  it("refreshes the access and ID tokens of the same person, and keeps the rest", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    const res = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    expect(res.status).toBe(204);
    expect(Object.keys(setCookies(res)).sort()).toEqual(["__Host-rainy_day_access", "__Host-rainy_day_expires", "__Host-rainy_day_id"]);
  });

  it("signs out: revokes the refresh token, clears every cookie, and a refresh is refused afterwards", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    const before = cookies.header();
    const csrf = cookies.csrf();
    const res = cookies.take(await request(app).post("/api/v1/auth/sign-out").set("Cookie", before).set("X-CSRF-Token", csrf));
    expect(res.status).toBe(204);
    expect(cookies.kept.size).toBe(0);
    for (const line of Object.values(setCookies(res))) expect(line).toMatch(/=; Path=\/; Expires=Thu, 01 Jan 1970/);

    const again = await request(app).post("/api/v1/auth/refresh").set("Cookie", before).set("X-CSRF-Token", csrf);
    expect([again.status, Object.keys(setCookies(again)).length]).toEqual([401, 6]);
  });

  it("ends a sign-out on time when Cognito does not answer the revocation", async () => {
    const { app } = appWith({ revokeLimitMs: 20 }, (provider) => ({ ...provider, revoke: () => new Promise(() => undefined) }));
    const { cookies } = await signIn(app);
    const res = await request(app).post("/api/v1/auth/sign-out").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    expect(res.status).toBe(204);
    await vi.waitFor(() => expect(output.join("")).toContain("sign_out_revoke_failed"));
  });

  it("answers 503 and keeps the cookies when Cognito cannot refresh", async () => {
    const { app } = appWith({}, (provider) => ({ ...provider, refresh: () => Promise.reject(new SignInUnavailable("out")) }));
    const { cookies } = await signIn(app);
    const res = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    expect([res.status, setCookies(res)]).toEqual([503, {}]);
  });

  it("never sends a refresh cookie that is not a token on to Cognito", async () => {
    const refresh = vi.fn();
    const { app } = appWith({}, (provider) => ({ ...provider, refresh }));
    const { cookies } = await signIn(app);
    cookies.kept.set("__Host-rainy_day_refresh", "made%20up%20token");
    const res = await request(app).post("/api/v1/auth/refresh").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    expect(res.status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("organisations", () => {
  const path = (id: string | number) => `/api/v1/organisations/${id}/overview`;

  it("names the organisation of the person in me", async () => {
    const { app } = appWith({ findOrganisation });
    const { cookies } = await signIn(app);
    const me = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect(me.body).toEqual({
      name: "Jordan Example",
      email: "jordan@example.com",
      organisation: { id: 1, name: "Umbrella & Sons" },
      role: "manager",
      permissions: [
        "claims.view",
        "claims.file",
        "claims.edit",
        "documents.upload",
        "claims.decide",
        "claims.assign",
        "claims.stage",
        "claims.close",
        "conditions.manage",
        "conditions.clear",
        "conditions.waive",
        "library.manage",
        "notes.add",
      ],
      personId: 1,
    });
  });

  it("names the role and permissions of an admin in me", async () => {
    const { app } = appWith({ findOrganisation: async () => ({ id: 1, name: "Umbrella & Sons", role: "admin", personId: 5 }) });
    const { cookies } = await signIn(app);
    const me = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect(me.body).toMatchObject({ organisation: { id: 1, name: "Umbrella & Sons" }, role: "admin", permissions: ["claims.view", "library.manage"], personId: 5 });
  });

  it("names null as the organisation of someone without one", async () => {
    const { app } = appWith({ findOrganisation });
    const riley = await signIn(app, { email: "riley@example.com", password: LOCAL_PASSWORD });
    const me = await request(app).get("/api/v1/auth/me").set("Cookie", riley.cookies.header());
    expect([me.status, me.body]).toEqual([200, { name: "Riley Example", email: "riley@example.com", organisation: null, role: null, permissions: [], personId: null }]);
  });

  it("says the organisation is unavailable while the database is out, logs it, and still names the person", async () => {
    const out = appWith({ findOrganisation: () => Promise.reject(Object.assign(new Error("made up"), { code: "ECONNREFUSED" })) }).app;
    const jordan = await signIn(out);
    const me = await request(out).get("/api/v1/auth/me").set("Cookie", jordan.cookies.header());
    expect([me.status, me.body]).toEqual([200, { name: "Jordan Example", email: "jordan@example.com", organisation: "unavailable", role: null, permissions: [], personId: null }]);
    await vi.waitFor(() => expect(output.join("")).toContain('"code":"ECONNREFUSED"'));
  });

  it("answers 401 to someone who is not signed in", async () => {
    const res = await request(appWith().app).get(path(1));
    expect([res.status, res.body, res.headers["cache-control"]]).toEqual([401, failure("not_signed_in"), "no-store"]);
  });

  it("gives the person's own organisation, with only its rows", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    const res = await request(app).get(path(1)).set("Cookie", cookies.header());
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body.companies.map((company: { name: string }) => company.name)).toEqual(["Umbrella & Sons"]);
    expect(res.body.latestClaims.map((claim: { company: string }) => claim.company)).toEqual(["Umbrella & Sons"]);
  });

  it.each([
    ["another organisation", 2],
    ["one that does not exist", 99],
    ["an id that is not a number", "abc"],
    ["an id of zero", 0],
  ])("answers 404 for %s", async (_name, id) => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    const res = await request(app).get(path(id)).set("Cookie", cookies.header());
    expect([res.status, res.body]).toEqual([404, failure("not_found")]);
  });

  it("never takes the organisation from the query string", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    const res = await request(app).get(`${path(2)}?organisationId=1`).set("Cookie", cookies.header());
    expect(res.status).toBe(404);
  });

  it("answers 403 to someone without an organisation", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app, { email: "riley@example.com", password: LOCAL_PASSWORD });
    const res = await request(app).get(path(2)).set("Cookie", cookies.header());
    expect([res.status, res.body]).toEqual([403, failure("no_organisation")]);
  });

  it("answers 503 when the database is out", async () => {
    const { app } = appWith({ findOrganisation: () => Promise.reject(new Error("made up")) });
    const { cookies } = await signIn(app);
    const res = await request(app).get(path(1)).set("Cookie", cookies.header());
    expect([res.status, res.body]).toEqual([503, failure("unavailable")]);
  });

  it("answers 404 when the sign-in is off", async () => {
    const app = createApp({ checkDatabase: async () => true, loadOverview: overview, auth: undefined, organisations: { find: findOrganisation, loadOverview: organisationOverview } });
    expect((await request(app).get(path(1))).status).toBe(404);
  });
});

describe("logs and modes", () => {
  it("writes no password, token or CSRF token into a log line", async () => {
    const { app } = appWith();
    const { cookies } = await signIn(app);
    await signIn(app, { ...JORDAN, password: "made-up-secret-password" });
    await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    await request(app).post("/api/v1/auth/refresh").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    await request(app).post("/api/v1/auth/sign-out").set("Cookie", cookies.header()).set("X-CSRF-Token", cookies.csrf());
    await vi.waitFor(() => expect(output.length).toBeGreaterThanOrEqual(5));
    const logged = inspect(output, { depth: null });
    expect(logged).toContain('"route":"/api/v1/auth/sign-in"');
    for (const secret of ["made-up-secret-password", LOCAL_PASSWORD, ...cookies.kept.values()]) {
      if (secret.length > 8) expect(logged).not.toContain(secret);
    }
  });

  it.each([
    ["get", "/api/v1/auth/me"],
    ["post", "/api/v1/auth/sign-in"],
    ["post", "/api/v1/auth/refresh"],
    ["post", "/api/v1/auth/sign-out"],
  ] as const)("answers 404 at %s %s when the sign-in is off, while the rest works", async (method, path) => {
    const app = createApp({ checkDatabase: async () => true, loadOverview: overview, auth: authRoutesFor({ kind: "off" }, {}) });
    expect((await request(app)[method](path)).status).toBe(404);
    expect((await request(app).get("/api/overview")).status).toBe(200);
  });

  it("refuses to start the local stand-in on AWS", () => {
    expect(() => authRoutesFor({ kind: "local" }, { AWS_EXECUTION_ENV: "AWS_ECS_FARGATE" })).toThrow("never runs on AWS");
  });

  it("signs in a made-up person on a computer, through the same routes", async () => {
    const app = createApp({ checkDatabase: async () => true, loadOverview: overview, auth: authRoutesFor({ kind: "local" }, {}) });
    const cookies = jar();
    cookies.take(await request(app).post("/api/v1/auth/sign-in").send(JORDAN));
    const me = await request(app).get("/api/v1/auth/me").set("Cookie", cookies.header());
    expect([me.status, me.body.name]).toEqual([200, "Jordan Example"]);
  });
});
