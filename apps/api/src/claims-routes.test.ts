import { EventEmitter, getEventListeners } from "node:events";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type FileAnswer, sendHistoryFile, untilStopped } from "./app.js";
import { createAttemptLimiter } from "./auth/attempts.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./auth/local-cognito.js";
import { createAuthRoutes } from "./auth/routes.js";
import { createTokenChecks } from "./auth/token-checks.js";
import type { Assignment, Claim, ClaimStore, DetailsChange, Owner } from "./claims.js";
import type { ConditionStore } from "./condition-store.js";
import type { ConditionTemplate, NewTemplate, TemplateChange } from "./condition-library.js";
import type { TemplateStore } from "./condition-library-store.js";
import type { Condition, ConditionMove } from "./conditions.js";
import type { AuditRow, HistoryStore } from "./history.js";
import { endRow, HISTORY_FILE_TIME_LIMIT_MS, type HistoryFile } from "./history-file.js";
import { currentRequestId } from "./log.js";
import type { FindOrganisation, Membership } from "./organisations.js";
import type { StageMove } from "./stages.js";
import type { TaskStore } from "./tasks.js";
import type { ClaimNote, NewNote, NoteStore } from "./notes.js";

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
  stage: "decided",
  openBlockingConditions: 0,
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
    // Claim 4 is at version 1; an edit with that version changes it, any other changes nothing.
    editDetails: vi.fn(async (tenant: number, id: number, change: DetailsChange, version: number) =>
      tenant === 1 && id === CLAIM.id && version === CLAIM.detailsVersion ? { ...CLAIM, ...change, detailsVersion: version + 1 } : undefined,
    ),

    // Claim 4 is at filed; a move from there changes it, any other changes nothing.
    moveStage: vi.fn(async (tenant: number, id: number, move: StageMove) => (tenant === 1 && id === CLAIM.id && move.from === CLAIM.stage ? { ...CLAIM, stage: move.to } : undefined)),
  };
}

/** Condition 9 of claim 4, open at version 1, a blocking one. */
const CONDITION: Condition = {
  id: 9,
  claimId: 4,
  title: "Police report",
  reason: "A theft is paid only with the report of the police.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: null,
  owner: null,
  dueOn: null,
  createdBy: "Avery Made-up",
  createdOn: "2026-12-20",
  version: 1,
  templateId: null,
  documents: [],
};

/** A made-up document of claim 4, linked to condition 9 by link 5. */
const DOCUMENT_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const LINKED = { linkId: 5, documentId: DOCUMENT_ID, fileName: "made-up-quote.pdf", linkedBy: "Avery Made-up", linkedOn: "2026-12-21", uploadedAt: "2026-12-20T10:00:00.000Z", sizeBytes: 2048 };

/**
 * Conditions of claim 4 of organisation 1: version 1 of condition 9 changes, any other version changes nothing. The
 * claim's one document links to it, and link 5 is removed from it.
 */
function someConditions(): ConditionStore {
  const onClaim = (tenant: number, claimId: number) => tenant === 1 && claimId === CLAIM.id;
  return {
    list: vi.fn(async (tenant: number, claimId: number) => (onClaim(tenant, claimId) ? [CONDITION] : [])),
    find: vi.fn(async (tenant: number, claimId: number, id: number) => (onClaim(tenant, claimId) && id === CONDITION.id ? CONDITION : undefined)),
    owners: vi.fn(async () => OWNERS.map(({ id, name }) => ({ id, name, role: "handler" as const }))),
    add: vi.fn(async (tenant: number, claimId: number, condition: { title: string; reason: string; blocking: boolean }) =>
      onClaim(tenant, claimId) ? { ...CONDITION, ...condition, id: 10 } : undefined,
    ),
    change: vi.fn(async (tenant: number, claimId: number, id: number, change: { ownerId?: number | null }, version: number) =>
      onClaim(tenant, claimId) && id === CONDITION.id && version === CONDITION.version ? { ...CONDITION, ...change, version: 2 } : undefined,
    ),
    move: vi.fn(async (tenant: number, claimId: number, id: number, move: ConditionMove, version: number) =>
      onClaim(tenant, claimId) && id === CONDITION.id && version === CONDITION.version && move.from === CONDITION.status ? { ...CONDITION, status: move.to, version: 2 } : undefined,
    ),
    link: vi.fn(async (tenant: number, claimId: number, id: number, documentId: string) =>
      onClaim(tenant, claimId) && id === CONDITION.id && documentId === DOCUMENT_ID ? { ...CONDITION, status: "received", version: 2, documents: [LINKED] } : undefined,
    ),
    unlink: vi.fn(async (tenant: number, claimId: number, id: number, linkId: number) =>
      onClaim(tenant, claimId) && id === CONDITION.id && linkId === LINKED.linkId ? { ...CONDITION, version: 2 } : undefined,
    ),
    findLink: vi.fn(async (tenant: number, claimId: number, id: number, linkId: number) =>
      onClaim(tenant, claimId) && id === CONDITION.id && linkId === LINKED.linkId ? { removed: false } : undefined,
    ),
    hasDocument: vi.fn(async (tenant: number, claimId: number, documentId: string) => onClaim(tenant, claimId) && documentId === DOCUMENT_ID),
  };
}

/** Entry 7 of the library of organisation 1, at version 1. */
const TEMPLATE: ConditionTemplate = { id: 7, title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10, active: true, version: 1 };

/** The library of organisation 1: version 1 of entry 7 changes, any other version changes nothing. */
function someTemplates(): TemplateStore {
  return {
    list: vi.fn(async (tenant: number) => (tenant === 1 ? [TEMPLATE] : [])),
    find: vi.fn(async (tenant: number, id: number) => (tenant === 1 && id === TEMPLATE.id ? TEMPLATE : undefined)),
    add: vi.fn(async (tenant: number, template: NewTemplate) => (tenant === 1 ? { ...TEMPLATE, ...template, id: 8 } : undefined)),
    change: vi.fn(async (tenant: number, id: number, change: TemplateChange, version: number) =>
      tenant === 1 && id === TEMPLATE.id && version === TEMPLATE.version ? { ...TEMPLATE, ...change, version: 2 } : undefined,
    ),
    count: vi.fn(async () => 1),
    titleTaken: vi.fn(async () => false),
  };
}

function appWith(claims: ClaimStore = oneClaim(), history?: HistoryStore, conditions?: ConditionStore, templates?: TemplateStore, tasks?: TaskStore, notes?: NoteStore) {
  const local = createLocalCognito({});
  const auth = createAuthRoutes({
    provider: local.provider,
    checks: createTokenChecks(local.pool, local.keys),
    secureCookies: false,
    perEmail: createAttemptLimiter({ limit: 2, windowMs: 60_000 }),
    findOrganisation,
  });
  const organisations = { find: findOrganisation, loadOverview: async () => ({ companies: [], latestClaims: [] }) };
  return createApp({ checkDatabase: async () => true, loadOverview: async () => ({ companies: [], latestClaims: [] }), auth, organisations, claims, history, conditions, templates, tasks, notes });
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

describe("the incident details", () => {
  const FILINGS = "/api/v1/organisations/1/claim-filings";
  const FACTS = { incidentOn: "2026-07-01", incidentPlace: "Garden hutch at home", cause: "illness_or_injury" };

  it("files a claim with its facts at its own address, and answers 201", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(FILINGS).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...NEW, ...FACTS });
    expect([res.status, res.headers["cache-control"]]).toEqual([201, "no-store"]);
    expect(claims.file).toHaveBeenCalledWith(1, { ...NEW, incident: FACTS }, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), "jordan@example.com", { kind: "person", personId: 1 });
  });

  it("refuses a filing with facts that lacks one, or the CSRF token, and stores nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const missing = await request(app).post(FILINGS).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...NEW, incidentOn: FACTS.incidentOn, cause: FACTS.cause });
    expect([missing.status, missing.body.error.field]).toEqual([400, "incidentPlace"]);
    expect((await request(app).post(FILINGS).set("Cookie", cookie).send({ ...NEW, ...FACTS })).status).toBe(403);
    expect(claims.file).not.toHaveBeenCalled();
  });

  it("files nothing at the address without facts when facts are sent there: they are dropped, as before", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    expect((await request(app).post(LIST).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ...NEW, ...FACTS })).status).toBe(201);
    expect(claims.file).toHaveBeenCalledWith(1, NEW, expect.any(String), "jordan@example.com", { kind: "person", personId: 1 });
  });

  it("changes the facts and answers 200 with the claim, never kept", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).patch(`${LIST}/4`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ detailsVersion: 1, cause: "flood" });
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toMatchObject({ id: 4, cause: "flood", detailsVersion: 2 });
    expect(claims.editDetails).toHaveBeenCalledWith(1, 4, { cause: "flood" }, 1, "avery@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 3 });
  });

  it("answers 401 to an edit without a sign-in and 403 without the CSRF token, and changes nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const anonymous = await request(app).patch(`${LIST}/4`).set("X-CSRF-Token", csrf).send({ detailsVersion: 1, cause: "flood" });
    expect(anonymous.status).toBe(403);
    const withoutToken = await request(app).patch(`${LIST}/4`).set("Cookie", cookie).send({ detailsVersion: 1, cause: "flood" });
    expect(withoutToken.status).toBe(403);
    expectErrorShape(withoutToken.body, "csrf_failed");
    // The CSRF token comes from the cookie of a session, so without a session only the cookie of the token is sent.
    const signedOut = await request(app).patch(`${LIST}/4`).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf).send({ detailsVersion: 1, cause: "flood" });
    expect(signedOut.status).toBe(401);
    expectErrorShape(signedOut.body, "not_signed_in");
    expect(claims.editDetails).not.toHaveBeenCalled();
  });

  it("answers 415 to a form body and 400 to no body, and changes nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const form = await request(app).patch(`${LIST}/4`).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("detailsVersion=1&cause=flood");
    expect(form.status).toBe(415);
    expectErrorShape(form.body, "unsupported_body");
    const empty = await request(app).patch(`${LIST}/4`).set("Cookie", cookie).set("X-CSRF-Token", csrf);
    expect(empty.status).toBe(400);
    expectErrorShape(empty.body, "bad_request");
    expect(claims.editDetails).not.toHaveBeenCalled();
  });

  it("answers 409 details_changed for an older version and 409 already_decided for a decided claim", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const stale = await request(app).patch(`${LIST}/4`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ detailsVersion: 7, cause: "flood" });
    expect(stale.status).toBe(409);
    expectErrorShape(stale.body, "details_changed");
    const decided = await request(app).patch(`${LIST}/6`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ detailsVersion: 1, cause: "flood" });
    expect(decided.status).toBe(409);
    expectErrorShape(decided.body, "already_decided");
  });

  it("passes the version of a decision to the store", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ detailsVersion: 1 });
    expect(res.status).toBe(200);
    expect(claims.decide).toHaveBeenCalledWith(1, 4, { status: "approved", note: null, detailsVersion: 1 }, "jordan@example.com", expect.any(String), { kind: "person", personId: 1 });
  });
});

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
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: [CLAIM, DECIDED, JORDANS], nextCursor: null, owner: null, stage: null, incidentDetails: true }]);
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
    expect(claims.decide).toHaveBeenCalledWith(1, 4, { status, note, detailsVersion: null }, "jordan@example.com", res.body.decidedOn, { kind: "person", personId: 1 });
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
    const out: ClaimStore = { list: fail, find: fail, file: fail, decide: fail, owners: fail, findOwner: fail, take: fail, assign: fail, editDetails: fail, moveStage: fail };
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

describe("the task route", () => {
  const TASKS = "/api/v1/organisations/1/tasks";
  const someTasks = (): TaskStore => ({
    list: vi.fn(async () => ({ counts: { all: 0, overdue: 0, condition: 0, deadline: 0, unassigned: 0, review: 0 }, tasks: [] })),
  });

  it("answers 401 without a sign-in, never kept, and asks nothing", async () => {
    const tasks = someTasks();
    const res = await request(appWith(oneClaim(), undefined, undefined, undefined, tasks)).get(TASKS);
    expect([res.status, res.headers["cache-control"]]).toEqual([401, "no-store"]);
    expectErrorShape(res.body, "not_signed_in");
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("gives the person's tasks with the query, never kept", async () => {
    const tasks = someTasks();
    const app = appWith(oneClaim(), undefined, undefined, undefined, tasks);
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(`${TASKS}?show=overdue&limit=5`).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toMatchObject({ data: [], kinds: ["condition", "deadline"], show: "overdue", nextCursor: null });
    expect(vi.mocked(tasks.list).mock.calls[0]?.slice(0, 3)).toEqual([1, 3, ["condition", "deadline"]]);
    expect(vi.mocked(tasks.list).mock.calls[0]?.[7]).toBe(6);
  });

  it("answers 400 for a filter it does not know, naming it", async () => {
    const app = appWith(oneClaim(), undefined, undefined, undefined, someTasks());
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(`${TASKS}?show=everything`).set("Cookie", cookie);
    expect([res.status, res.body.error.field]).toEqual([400, "show"]);
  });

  it("answers 404 for another organisation, and asks nothing", async () => {
    const tasks = someTasks();
    const app = appWith(oneClaim(), undefined, undefined, undefined, tasks);
    const { cookie } = await signIn(app, "riley@example.com");
    const res = await request(app).get(TASKS).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"]]).toEqual([404, "no-store"]);
    expectErrorShape(res.body, "not_found");
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("answers 404 from an API without the tasks", async () => {
    const app = appWith();
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(TASKS).set("Cookie", cookie);
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
  });
});

describe("the note routes", () => {
  const NOTES = "/api/v1/organisations/1/claims/4/notes";
  const NOTE: ClaimNote = { id: 11, claimId: 4, body: "Made-up note: called the holder.", authorId: 3, author: "Avery Made-up", createdAt: "2026-12-20T09:00:00.000Z", corrects: null, corrected: false };
  /** The notes of claim 4 of organisation 1: note 11, which a new note may correct. */
  const someNotes = (): NoteStore => ({
    list: vi.fn(async (tenant: number, claimId: number) => (tenant === 1 && claimId === 4 ? [NOTE] : [])),
    find: vi.fn(async (tenant: number, claimId: number, id: number) => (tenant === 1 && claimId === 4 && id === NOTE.id ? NOTE : undefined)),
    add: vi.fn(async (tenant: number, claimId: number, note: NewNote) =>
      tenant === 1 && claimId === 4 && (note.correctsId === null || note.correctsId === NOTE.id) ? { ...NOTE, id: 12, body: note.body, corrects: null } : undefined,
    ),
  });
  const notesApp = (notes = someNotes()) => ({ notes, app: appWith(oneClaim(), undefined, undefined, undefined, undefined, notes) });

  it("lists the notes of a claim for every role, never kept, and answers 401 without a sign-in", async () => {
    const { app } = notesApp();
    expect((await request(app).get(NOTES)).status).toBe(401);
    const { cookie } = await signIn(app, "quinn@example.com");
    const res = await request(app).get(NOTES).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: [NOTE], nextCursor: null }]);
  });

  it("adds a note as the signed-in person, never kept", async () => {
    const { app, notes } = notesApp();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ body: "  Made-up note\nwith two lines.  " });
    expect([res.status, res.headers["cache-control"], res.body.body]).toEqual([201, "no-store", "Made-up note\nwith two lines."]);
    expect(vi.mocked(notes.add).mock.calls[0]?.slice(0, 4)).toEqual([1, 4, { body: "Made-up note\nwith two lines.", correctsId: null }, "avery@example.com"]);
  });

  it("refuses a write without the CSRF token, without a sign-in, or with a form body, and writes nothing", async () => {
    const { app, notes } = notesApp();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const withoutToken = await request(app).post(NOTES).set("Cookie", cookie).send({ body: "Made-up." });
    expect(withoutToken.status).toBe(403);
    expectErrorShape(withoutToken.body, "csrf_failed");
    const signedOut = await request(app).post(NOTES).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf).send({ body: "Made-up." });
    expect(signedOut.status).toBe(401);
    const form = await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("body=Made-up");
    expect(form.status).toBe(415);
    expect(notes.add).not.toHaveBeenCalled();
  });

  it("refuses a body above 32 kB before it is read, and takes 2,000 characters written as JSON escapes", async () => {
    const { app, notes } = notesApp();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const big = await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", "application/json").send(JSON.stringify({ body: "a".repeat(33_000) }));
    expect([big.status, big.headers["cache-control"]]).toEqual([413, "no-store"]);
    expect(notes.add).not.toHaveBeenCalled();
    const escaped = `{"body": "${"\\u00e9".repeat(2_000)}"}`;
    expect(Buffer.byteLength(escaped)).toBeGreaterThan(8_000);
    const taken = await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).set("Content-Type", "application/json").send(escaped);
    expect(taken.status).toBe(201);
  });

  it("answers 422 for a note of another claim to correct, naming the field", async () => {
    const { app } = notesApp();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ body: "Made-up correction.", correctsId: 99 });
    expect([res.status, res.body.error.code, res.body.error.field]).toEqual([422, "unknown_note", "correctsId"]);
  });

  it("answers 404 for another organisation and for a claim it does not have, and reads nothing of another", async () => {
    const { app, notes } = notesApp();
    const riley = await signIn(app, "riley@example.com");
    const other = await request(app).get(NOTES).set("Cookie", riley.cookie);
    expect([other.status, other.headers["cache-control"]]).toEqual([404, "no-store"]);
    const added = await request(app).post(NOTES).set("Cookie", riley.cookie).set("X-CSRF-Token", riley.csrf).send({ body: "Made-up." });
    expect(added.status).toBe(404);
    expect(notes.list).not.toHaveBeenCalled();
    expect(notes.add).not.toHaveBeenCalled();
    const avery = await signIn(app, "avery@example.com");
    const missing = await request(app).get("/api/v1/organisations/1/claims/77/notes").set("Cookie", avery.cookie);
    expect(missing.status).toBe(404);
    expect(notes.list).not.toHaveBeenCalled();
  });

  it("answers 404 from an API without the notes", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    expect((await request(app).get(NOTES).set("Cookie", cookie)).status).toBe(404);
    expect((await request(app).post(NOTES).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ body: "Made-up." })).status).toBe(404);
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

describe("the stage route", () => {
  const STAGE = `${LIST}/4/stage`;

  it("moves the stage for a handler, as the signed-in person, with the whole claim, never kept", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(STAGE).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ stage: "gathering_evidence", currentStage: "filed" });
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { ...CLAIM, stage: "gathering_evidence" }]);
    expect(claims.moveStage).toHaveBeenCalledWith(
      1,
      4,
      { from: "filed", to: "gathering_evidence", status: null, permission: "claims.stage" },
      "avery@example.com",
      ["handler", "adjuster", "manager"],
      { kind: "person", personId: 3 },
    );
  });

  it("answers 401 without a session, and moves nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { csrf } = await signIn(app, "avery@example.com");
    // The CSRF token comes from the cookie of a session, so without a session only the cookie of the token is sent.
    const res = await request(app).post(STAGE).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf).send({ stage: "in_review", currentStage: "filed" });
    expect(res.status).toBe(401);
    expectErrorShape(res.body, "not_signed_in");
    expect(claims.moveStage).not.toHaveBeenCalled();
  });

  it("refuses without the CSRF token, and moves nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).post(STAGE).set("Cookie", cookie).send({ stage: "in_review", currentStage: "filed" });
    expect(res.status).toBe(403);
    expectErrorShape(res.body, "csrf_failed");
    expect(claims.moveStage).not.toHaveBeenCalled();
  });

  it("answers a form with 415, and moves nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(STAGE).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("stage=in_review&currentStage=filed");
    expect(res.status).toBe(415);
    expectErrorShape(res.body, "unsupported_body");
    expect(claims.moveStage).not.toHaveBeenCalled();
  });

  it("answers a move from a stage the claim left with 409 stage_changed, in exactly the error shape", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(STAGE).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ stage: "in_review", currentStage: "gathering_evidence" });
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([
      409,
      "no-store",
      { error: { code: "stage_changed", message: "Someone moved this claim to another stage first. Reload it to see where it is now." } },
    ]);
  });

  it("answers a move the status does not allow with 422 stage_not_allowed", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/6/stage`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ stage: "closed", currentStage: "decided" });
    expect([res.status, res.body]).toEqual([422, { error: { code: "stage_not_allowed", message: "This claim cannot move to that stage." } }]);
  });

  it("answers 404 for a claim of another organisation, and moves nothing", async () => {
    const claims = oneClaim();
    const app = appWith(claims);
    const { cookie, csrf } = await signIn(app, "riley@example.com");
    const res = await request(app).post(STAGE).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ stage: "in_review", currentStage: "filed" });
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
    expect(claims.moveStage).not.toHaveBeenCalled();
  });
});

describe("the condition routes", () => {
  const CONDITIONS = `${LIST}/4/conditions`;
  const ADD = { title: "Police report", reason: "A theft is paid only with the report of the police.", blocking: true };
  const WRITES = [
    { name: "an add", method: "post", path: CONDITIONS, body: ADD, store: "add" },
    { name: "a change", method: "patch", path: `${CONDITIONS}/9`, body: { version: 1, ownerId: 3 }, store: "change" },
    { name: "a move", method: "post", path: `${CONDITIONS}/9/status`, body: { status: "received", currentStatus: "open", version: 1 }, store: "move" },
  ] as const;
  const send = (app: ReturnType<typeof appWith>, write: (typeof WRITES)[number]) => (write.method === "post" ? request(app).post(write.path) : request(app).patch(write.path));

  it("lists the conditions of a claim with the possible owners, never kept", async () => {
    const conditions = someConditions();
    const app = appWith(oneClaim(), undefined, conditions);
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(CONDITIONS).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"]]).toEqual([200, "no-store"]);
    expect(res.body).toMatchObject({ data: [CONDITION], owners: expect.any(Array) });
    expect(conditions.list).toHaveBeenCalledWith(1, 4);
  });

  it("adds with 201, changes and moves with 200, each answering the whole condition, never kept", async () => {
    for (const [write, status, body] of [
      [WRITES[0], 201, { ...CONDITION, ...ADD, id: 10 }],
      [WRITES[1], 200, { ...CONDITION, ownerId: 3, version: 2 }],
      [WRITES[2], 200, { ...CONDITION, status: "received", version: 2 }],
    ] as const) {
      const app = appWith(oneClaim(), undefined, someConditions());
      const { cookie, csrf } = await signIn(app, "avery@example.com");
      const res = await send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(write.body);
      expect([res.status, res.headers["cache-control"], res.body]).toEqual([status, "no-store", body]);
    }
  });

  for (const write of WRITES) {
    it(`refuses ${write.name} without the CSRF token, without a session, and as a form, and writes nothing`, async () => {
      const conditions = someConditions();
      const app = appWith(oneClaim(), undefined, conditions);
      const { cookie, csrf } = await signIn(app, "avery@example.com");
      const noToken = await send(app, write).set("Cookie", cookie).send(write.body);
      expect(noToken.status).toBe(403);
      expectErrorShape(noToken.body, "csrf_failed");
      const noSession = await send(app, write).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf).send(write.body);
      expect(noSession.status).toBe(401);
      expectErrorShape(noSession.body, "not_signed_in");
      const form = await send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("version=1");
      expect(form.status).toBe(415);
      expectErrorShape(form.body, "unsupported_body");
      expect(conditions[write.store]).not.toHaveBeenCalled();
    });
  }

  it("answers a write at an old version with 409 condition_changed, in exactly the error shape", async () => {
    const app = appWith(oneClaim(), undefined, someConditions());
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).patch(`${CONDITIONS}/9`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ version: 3, ownerId: 3 });
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([
      409,
      "no-store",
      { error: { code: "condition_changed", message: "Someone changed this condition first. Reload the claim to see it as it is now." } },
    ]);
  });

  it("answers an approval while a blocking condition is open with 403 conditions_open", async () => {
    const claims = oneClaim();
    claims.decide = vi.fn(async () => undefined);
    claims.find = vi.fn(async () => ({ ...CLAIM, openBlockingConditions: 1 }));
    const app = appWith(claims, undefined, someConditions());
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(`${LIST}/4/approve`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({});
    expect([res.status, res.body]).toEqual([403, { error: { code: "conditions_open", message: "Clear or waive every blocking condition before approving this claim." } }]);
  });

  it("answers 404 for a claim of another organisation, and writes nothing", async () => {
    const conditions = someConditions();
    const app = appWith(oneClaim(), undefined, conditions);
    const { cookie, csrf } = await signIn(app, "riley@example.com");
    const res = await request(app).post(CONDITIONS).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(ADD);
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
    expect(conditions.add).not.toHaveBeenCalled();
  });

  it("are not there without a store of conditions", async () => {
    const app = appWith();
    const { cookie } = await signIn(app, "avery@example.com");
    expect((await request(app).get(CONDITIONS).set("Cookie", cookie)).status).toBe(404);
  });
});

describe("the evidence routes", () => {
  const LINKS = `${LIST}/4/conditions/9/documents`;
  const WRITES = [
    { name: "a link", method: "post", path: LINKS, body: { documentId: DOCUMENT_ID }, store: "link" },
    { name: "a removal", method: "delete", path: `${LINKS}/5`, body: undefined, store: "unlink" },
  ] as const;
  const send = (app: ReturnType<typeof appWith>, write: (typeof WRITES)[number]) => (write.method === "post" ? request(app).post(write.path) : request(app).delete(write.path));

  it("links with 201 and removes with 200, each answering the whole condition, never kept", async () => {
    for (const [write, status, body] of [
      [WRITES[0], 201, { ...CONDITION, status: "received", version: 2, documents: [LINKED] }],
      [WRITES[1], 200, { ...CONDITION, version: 2 }],
    ] as const) {
      const conditions = someConditions();
      const app = appWith(oneClaim(), undefined, conditions);
      const { cookie, csrf } = await signIn(app, "avery@example.com");
      const sent = send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf);
      const res = write.body === undefined ? await sent : await sent.send(write.body);
      expect([res.status, res.headers["cache-control"], res.body]).toEqual([status, "no-store", body]);
    }
  });

  it("answers a document linked already with 200 and the condition", async () => {
    const conditions = someConditions();
    const stored = { ...CONDITION, status: "received", documents: [LINKED] };
    conditions.link = vi.fn(async () => undefined);
    conditions.find = vi.fn(async () => stored);
    const app = appWith(oneClaim(), undefined, conditions);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const res = await request(app).post(LINKS).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ documentId: DOCUMENT_ID });
    expect([res.status, res.body]).toEqual([200, stored]);
  });

  it("answers a decided claim with 409 and a document of another claim with 422, in exactly the error shape", async () => {
    const decided = oneClaim();
    decided.find = vi.fn(async () => ({ ...CLAIM, status: "rejected" as const }));
    const app = appWith(decided, undefined, someConditions());
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    const late = await request(app).post(LINKS).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ documentId: "6f1c2e3d-4a5b-4c6d-8e7f-8091a2b3c4d5" });
    expect([late.status, late.body]).toEqual([409, { error: { code: "already_decided", message: "Someone already decided this claim." } }]);
    const other = appWith(oneClaim(), undefined, someConditions());
    const signed = await signIn(other, "avery@example.com");
    const unknown = await request(other).post(LINKS).set("Cookie", signed.cookie).set("X-CSRF-Token", signed.csrf).send({ documentId: "6f1c2e3d-4a5b-4c6d-8e7f-8091a2b3c4d5" });
    expect([unknown.status, unknown.body]).toEqual([422, { error: { code: "unknown_document", message: "Choose a document of this claim.", field: "documentId" } }]);
  });

  for (const write of WRITES) {
    it(`refuses ${write.name} without the CSRF token, without a session, and as a form, and writes nothing`, async () => {
      const conditions = someConditions();
      const app = appWith(oneClaim(), undefined, conditions);
      const { cookie, csrf } = await signIn(app, "avery@example.com");
      const noToken = await send(app, write).set("Cookie", cookie);
      expect(noToken.status).toBe(403);
      expectErrorShape(noToken.body, "csrf_failed");
      const noSession = await send(app, write).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf);
      expect(noSession.status).toBe(401);
      expectErrorShape(noSession.body, "not_signed_in");
      const form = await send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("documentId=made-up");
      expect(form.status).toBe(415);
      expectErrorShape(form.body, "unsupported_body");
      expect(conditions[write.store]).not.toHaveBeenCalled();
    });
  }

  it("refuses a removal that carries a JSON body, and removes nothing", async () => {
    const conditions = someConditions();
    const app = appWith(oneClaim(), undefined, conditions);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    for (const body of [{ linkId: 6 }, {}]) {
      const res = await request(app).delete(`${LINKS}/5`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(body);
      expect([res.status, res.body]).toEqual([400, { error: { code: "bad_request", message: "This request takes no body." } }]);
    }
    expect(conditions.unlink).not.toHaveBeenCalled();
  });

  it("answers 404 for a link that is not on the condition, and for another organisation, and writes nothing", async () => {
    const conditions = someConditions();
    const app = appWith(oneClaim(), undefined, conditions);
    const { cookie, csrf } = await signIn(app, "avery@example.com");
    expect((await request(app).delete(`${LINKS}/6`).set("Cookie", cookie).set("X-CSRF-Token", csrf)).status).toBe(404);
    const riley = await signIn(app, "riley@example.com");
    const res = await request(app).post(LINKS).set("Cookie", riley.cookie).set("X-CSRF-Token", riley.csrf).send({ documentId: DOCUMENT_ID });
    expect(res.status).toBe(404);
    expect(conditions.link).not.toHaveBeenCalled();
  });
});

describe("the library routes", () => {
  const LIBRARY = "/api/v1/organisations/1/condition-templates";
  const ADD = { title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10 };
  const WRITES = [
    { name: "an add", method: "post", path: LIBRARY, body: ADD, store: "add" },
    { name: "a change", method: "patch", path: `${LIBRARY}/7`, body: { version: 1, active: false }, store: "change" },
  ] as const;
  const send = (app: ReturnType<typeof appWith>, write: (typeof WRITES)[number]) => (write.method === "post" ? request(app).post(write.path) : request(app).patch(write.path));

  it("lists the library of the organisation, never kept", async () => {
    const templates = someTemplates();
    const app = appWith(oneClaim(), undefined, undefined, templates);
    const { cookie } = await signIn(app, "avery@example.com");
    const res = await request(app).get(LIBRARY).set("Cookie", cookie);
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([200, "no-store", { data: [TEMPLATE] }]);
    expect(templates.list).toHaveBeenCalledWith(1);
  });

  it("adds with 201 and changes with 200, each answering the whole entry, never kept", async () => {
    for (const [write, status, body] of [
      [WRITES[0], 201, { ...TEMPLATE, ...ADD, id: 8 }],
      [WRITES[1], 200, { ...TEMPLATE, active: false, version: 2 }],
    ] as const) {
      const app = appWith(oneClaim(), undefined, undefined, someTemplates());
      const { cookie, csrf } = await signIn(app);
      const res = await send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf).send(write.body);
      expect([res.status, res.headers["cache-control"], res.body]).toEqual([status, "no-store", body]);
    }
  });

  for (const write of WRITES) {
    it(`refuses ${write.name} without the CSRF token, without a session, and as a form, and writes nothing`, async () => {
      const templates = someTemplates();
      const app = appWith(oneClaim(), undefined, undefined, templates);
      const { cookie, csrf } = await signIn(app);
      const noToken = await send(app, write).set("Cookie", cookie).send(write.body);
      expect(noToken.status).toBe(403);
      expectErrorShape(noToken.body, "csrf_failed");
      const noSession = await send(app, write).set("Cookie", `rainy_day_csrf=${csrf}`).set("X-CSRF-Token", csrf).send(write.body);
      expect(noSession.status).toBe(401);
      expectErrorShape(noSession.body, "not_signed_in");
      const form = await send(app, write).set("Cookie", cookie).set("X-CSRF-Token", csrf).type("form").send("version=1");
      expect(form.status).toBe(415);
      expectErrorShape(form.body, "unsupported_body");
      expect(templates[write.store]).not.toHaveBeenCalled();
    });
  }

  it("answers a change at an old version with 409 template_changed, in exactly the error shape", async () => {
    const app = appWith(oneClaim(), undefined, undefined, someTemplates());
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).patch(`${LIBRARY}/7`).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ version: 3, active: false });
    expect([res.status, res.headers["cache-control"], res.body]).toEqual([
      409,
      "no-store",
      { error: { code: "template_changed", message: "Someone changed this library entry first. Reload to see it as it is now." } },
    ]);
  });

  it("are not there without a library", async () => {
    const app = appWith();
    const { cookie } = await signIn(app, "avery@example.com");
    expect((await request(app).get(LIBRARY).set("Cookie", cookie)).status).toBe(404);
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
      listForward: vi.fn(async () => []),
      documents: vi.fn(async () => []),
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
    const failing = appWith(oneClaim(), { list: async () => Promise.reject(new Error("made-up outage")), listForward: async () => [], documents: async () => [], names: async () => [] });
    const out = await request(failing).get(HISTORY).set("Cookie", (await signIn(failing)).cookie);
    expect(out.status).toBe(503);
    expectErrorShape(out.body, "unavailable");
  });
});

describe("the history download", () => {
  const DOWNLOAD = `${LIST}/6/history/download`;
  const PEOPLE_NAMES: Record<number, string> = { 1: "Jordan Made-up", 3: "Avery Made-up", 4: "Morgan Made-up" };
  /** Jordan gives claim 6 to Morgan, by turns with taking it back, this many times. */
  const rowsOf = (count: number): AuditRow[] =>
    Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      action: "claim.owner_changed",
      actorType: "person" as const,
      actorId: 1,
      oldValues: { ownerId: index % 2 === 0 ? null : 4 },
      newValues: { ownerId: index % 2 === 0 ? 4 : null },
      occurredAt: new Date(Date.UTC(2026, 6, 21, 9, 0, index)),
    }));

  function storeOf(rows: AuditRow[]) {
    return {
      list: vi.fn(async () => []),
      listForward: vi.fn(async (_tenant: number, _claim: number, after: string | null, limit: number) =>
        rows.filter((row) => after === null || BigInt(row.id) > BigInt(after)).slice(0, limit),
      ),
      documents: vi.fn(async () => [
        { id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-vet-bill.pdf", contentType: "application/pdf" as const, sizeBytes: 84_000, createdAt: "2026-07-20T08:00:00.123456Z", uploadedBy: "Avery Made-up" },
      ]),
      names: vi.fn(async (_tenant: number, ids: number[]) => ids.flatMap((id) => (PEOPLE_NAMES[id] === undefined ? [] : [{ id, name: PEOPLE_NAMES[id] }]))),
    } satisfies HistoryStore;
  }

  /** The body as it arrived over a real connection, and whether the connection ended before the whole answer came. */
  async function download(app: ReturnType<typeof appWith>, cookie: string) {
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}${DOWNLOAD}`, { headers: { Cookie: cookie } });
      const reader = response.body?.getReader();
      // Keeps the byte order mark, which the decoder would drop.
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      let text = "";
      let cut = false;
      try {
        for (;;) {
          const part = await reader?.read();
          if (part === undefined || part.done) break;
          text += decoder.decode(part.value, { stream: true });
        }
      } catch {
        cut = true;
      }
      return { response, text, cut };
    } finally {
      server.close();
    }
  }

  it("answers 401 without a sign-in, and reads nothing", async () => {
    const history = storeOf(rowsOf(2));
    const res = await request(appWith(oneClaim(), history)).get(DOWNLOAD);
    expect(res.status).toBe(401);
    expectErrorShape(res.body, "not_signed_in");
    expect(history.documents).not.toHaveBeenCalled();
  });

  it("gives the whole history as a CSV file that is never kept, in pieces of unknown length", async () => {
    const history = storeOf(rowsOf(2));
    const app = appWith(oneClaim(), history);
    const { cookie } = await signIn(app, "avery@example.com");
    const { response, text, cut } = await download(app, cookie);
    expect([response.status, cut]).toEqual([200, false]);
    expect(Object.fromEntries(["content-type", "content-disposition", "x-content-type-options", "content-security-policy", "cache-control"].map((name) => [name, response.headers.get(name)]))).toEqual({
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": expect.stringMatching(/^attachment; filename="claim-6-history-\d{4}-\d{2}-\d{2}\.csv"; filename\*=UTF-8''claim-6-history-/),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, no-store",
    });
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("transfer-encoding")).toBe("chunked");
    expect(text.startsWith('\uFEFF"Section","Time (UTC)","Person","Event","Detail"\r\n')).toBe(true);
    for (const part of ['"Decision note","The made-up vet bill checks out."', '"Downloaded by","Avery Made-up"', "made-up-vet-bill.pdf. PDF, 82 KB", "Jordan Made-up assigned the claim to Morgan Made-up.", "Jordan Made-up unassigned Morgan Made-up."]) {
      expect(text).toContain(part);
    }
    expect(text.endsWith(endRow())).toBe(true);
    expect(text).not.toMatch(/@example\.com|"ownerId"|requestId/);
    expect(history.listForward).toHaveBeenCalledWith(1, 6, null, 500);
  });

  it("answers 404 as JSON for a claim or an organisation that is not the person's, reading no history", async () => {
    const history = storeOf(rowsOf(2));
    const app = appWith(oneClaim(), history);
    const jordan = await signIn(app);
    const riley = await signIn(app, "riley@example.com");
    for (const [path, cookie] of [
      [DOWNLOAD, riley.cookie],
      ["/api/v1/organisations/2/claims/6/history/download", jordan.cookie],
      [`${LIST}/5/history/download`, jordan.cookie],
    ] as const) {
      const res = await request(app).get(path).set("Cookie", cookie);
      expect(res.status).toBe(404);
      expectErrorShape(res.body, "not_found");
    }
    expect([history.documents, history.listForward, history.names].map((method) => method.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("answers 404 where the API has no history, and 503 as JSON when the database fails before the first byte", async () => {
    const without = appWith();
    const res = await request(without).get(DOWNLOAD).set("Cookie", (await signIn(without)).cookie);
    expect(res.status).toBe(404);
    expectErrorShape(res.body, "not_found");
    const history = storeOf([]);
    history.documents.mockRejectedValue(new Error("made-up outage"));
    const failing = appWith(oneClaim(), history);
    const out = await request(failing).get(DOWNLOAD).set("Cookie", (await signIn(failing)).cookie);
    expect([out.status, out.headers["content-type"]]).toEqual([503, "application/json; charset=utf-8"]);
    expectErrorShape(out.body, "unavailable");
  });

  it("ends the connection without the last row when the database fails in the second batch", async () => {
    const history = storeOf(rowsOf(501));
    // The second batch fails a moment later, once the first has reached the visitor.
    const failure = Object.assign(new Error("made-up timeout"), { code: "57014" });
    history.listForward
      .mockImplementationOnce(async () => rowsOf(500))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(failure), 100)));
    const write = vi.mocked(process.stdout.write);
    const app = appWith(oneClaim(), history);
    const { response, text, cut } = await download(app, (await signIn(app)).cookie);
    expect([response.status, cut]).toEqual([200, true]);
    expect(text).toContain("Jordan Made-up assigned the claim to Morgan Made-up.");
    expect(text).not.toContain("End of history");
    // A failed read counts as a database error, which the alarm counts.
    const lines = write.mock.calls.map(([line]) => String(line));
    expect(lines.find((line) => line.includes('"event":"database_error"'))).toContain('"code":"57014"');
    expect(lines.some((line) => line.includes("history_download_failed"))).toBe(false);
  });
});

/** An answer that records what is sent, and whose writes can say that it is full. */
class FakeAnswer extends EventEmitter implements FileAnswer {
  destroyed = false;
  ended = false;
  full = false;
  written: string[] = [];
  sent: { status: number; body?: unknown; headers?: Record<string, string> } | undefined;
  /** Called after each write, such as to close the answer. */
  afterWrite: (answer: FakeAnswer) => void = () => undefined;

  status(code: number) {
    const sent: { status: number; body?: unknown; headers?: Record<string, string> } = { status: code };
    this.sent = sent;
    return {
      json: (body: unknown) => {
        sent.body = body;
      },
      set: (headers: Record<string, string>) => {
        sent.headers = headers;
      },
    };
  }

  write(chunk: string): boolean {
    this.written.push(chunk);
    this.afterWrite(this);
    return !this.full;
  }

  end() {
    this.ended = true;
  }

  destroy() {
    this.destroyed = true;
    this.emit("close");
  }

  listening() {
    return this.listenerCount("drain") + this.listenerCount("close");
  }
}

describe("untilStopped", () => {
  it("leaves no listener behind after reads that succeed or fail, and gives STOPPED on an abort", async () => {
    const stop = new AbortController();
    for (let index = 0; index < 10_000; index += 1) expect(await untilStopped(Promise.resolve(index), stop.signal)).toBe(index);
    await expect(untilStopped(Promise.reject(new Error("made-up failure")), stop.signal)).rejects.toThrow("made-up failure");
    expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
    const waiting = untilStopped(new Promise(() => undefined), stop.signal);
    expect(getEventListeners(stop.signal, "abort")).toHaveLength(1);
    stop.abort();
    expect(typeof (await waiting)).toBe("symbol");
    expect(typeof (await untilStopped(Promise.reject(new Error("made-up late failure")), stop.signal))).toBe("symbol");
  });
});

describe("sendHistoryFile", () => {
  /** A file whose rest notes each batch it reads. */
  function fileOf(reads: string[]): HistoryFile {
    async function* rest() {
      for (const batch of ["documents", "history"]) {
        reads.push(batch);
        yield `"${batch}"\r\n`;
      }
      yield endRow();
    }
    return { headers: { "Content-Type": "text/csv; charset=utf-8" }, head: '"head"\r\n', firstDocuments: [], rest: rest() };
  }

  afterEach(() => vi.useRealTimers());

  it("sends the head and every batch, then ends", async () => {
    const answer = new FakeAnswer();
    const reads: string[] = [];
    await sendHistoryFile(answer, async () => fileOf(reads));
    expect(answer.written).toEqual(['"head"\r\n', '"documents"\r\n', '"history"\r\n', endRow()]);
    expect([answer.sent?.status, answer.ended, answer.destroyed, answer.listening()]).toEqual([200, true, false, 0]);
  });

  it("reads no further batch once the visitor left after the first chunk", async () => {
    const answer = new FakeAnswer();
    answer.afterWrite = (self) => {
      self.destroyed = true;
      self.emit("close");
    };
    const reads: string[] = [];
    const file = fileOf(reads);
    await sendHistoryFile(answer, async () => file);
    expect([answer.written.length, reads, answer.ended, answer.listening()]).toEqual([1, [], false, 0]);
    expect(await file.rest.next()).toEqual({ done: true, value: undefined });
  });

  it("stops waiting for room at once when the visitor leaves, reads nothing more and leaves no listener", async () => {
    const answer = new FakeAnswer();
    answer.full = true;
    const reads: string[] = [];
    const sending = sendHistoryFile(answer, async () => fileOf(reads));
    await vi.waitFor(() => expect(answer.listenerCount("drain")).toBe(1));
    answer.emit("close");
    await sending;
    expect([answer.written.length, reads, answer.ended, answer.listening()]).toEqual([1, [], false, 0]);
  });

  it("goes on after the answer has room again", async () => {
    const answer = new FakeAnswer();
    answer.full = true;
    const reads: string[] = [];
    const sending = sendHistoryFile(answer, async () => fileOf(reads));
    await vi.waitFor(() => expect(answer.listenerCount("drain")).toBe(1));
    answer.full = false;
    answer.emit("drain");
    await sending;
    expect([answer.written.length, reads, answer.ended, answer.listening()]).toEqual([4, ["documents", "history"], true, 0]);
  });

  it("ends a wait for room at the time limit, and destroys the answer", async () => {
    vi.useFakeTimers();
    const write = vi.mocked(process.stdout.write);
    const answer = new FakeAnswer();
    answer.full = true;
    const reads: string[] = [];
    const sending = sendHistoryFile(answer, async () => fileOf(reads));
    await vi.advanceTimersByTimeAsync(HISTORY_FILE_TIME_LIMIT_MS - 1);
    expect(answer.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await sending;
    expect([answer.written.length, reads, answer.ended, answer.destroyed, answer.listening()]).toEqual([1, [], false, true, 0]);
    expect(write.mock.calls.some(([line]) => String(line).includes("history_download_timeout"))).toBe(true);
  });

  it("answers 503 as JSON when the time limit comes before the file, and drops the file that comes late", async () => {
    vi.useFakeTimers();
    const answer = new FakeAnswer();
    const reads: string[] = [];
    const file = fileOf(reads);
    let deliver: (value: HistoryFile) => void = () => undefined;
    const sending = sendHistoryFile(answer, () => new Promise<HistoryFile>((resolve) => (deliver = resolve)));
    await vi.advanceTimersByTimeAsync(HISTORY_FILE_TIME_LIMIT_MS);
    await sending;
    expect(answer.sent).toEqual({ status: 503, body: { error: { code: "unavailable", message: "This is not available right now." } } });
    deliver(file);
    await vi.advanceTimersByTimeAsync(0);
    expect([answer.written, reads]).toEqual([[], []]);
    expect(await file.rest.next()).toEqual({ done: true, value: undefined });
  });

  it("adds one stop listener per read and removes it when the read settles, over many chunks", async () => {
    const answer = new FakeAnswer();
    const counts: number[] = [];
    let seen: AbortSignal | undefined;
    async function* many() {
      for (let index = 0; index < 2_000; index += 1) {
        // As a query would, the read waits before it gives its batch.
        await Promise.resolve();
        if (seen !== undefined) counts.push(getEventListeners(seen, "abort").length);
        yield `"${index}"\r\n`;
      }
      yield endRow();
    }
    await sendHistoryFile(answer, async (signal) => {
      seen = signal;
      return { headers: {}, head: "", firstDocuments: [], rest: many() };
    });
    expect(counts).toHaveLength(2_000);
    expect(new Set(counts)).toEqual(new Set([1]));
    expect(seen && getEventListeners(seen, "abort")).toHaveLength(0);
    expect(answer.ended).toBe(true);
  });

  it("aborts the preparation when the visitor leaves before the first byte, sends nothing and drops the late file", async () => {
    const write = vi.mocked(process.stdout.write);
    const answer = new FakeAnswer();
    const reads: string[] = [];
    const file = fileOf(reads);
    let seen: AbortSignal | undefined;
    let deliver: (value: HistoryFile) => void = () => undefined;
    const sending = sendHistoryFile(answer, (signal) => {
      seen = signal;
      return new Promise<HistoryFile>((resolve) => (deliver = resolve));
    });
    answer.emit("close");
    await sending;
    expect([seen?.aborted, answer.sent, answer.written]).toEqual([true, undefined, []]);
    deliver(file);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reads).toEqual([]);
    expect(await file.rest.next()).toEqual({ done: true, value: undefined });
    const lines = write.mock.calls.map(([line]) => String(line));
    expect(lines.some((line) => line.includes("history_download_aborted"))).toBe(true);
    expect(lines.some((line) => line.includes("database_error") || line.includes("history_download_failed"))).toBe(false);
  });

  it("logs a failed write apart from a database error, and ends the connection", async () => {
    const write = vi.mocked(process.stdout.write);
    const answer = new FakeAnswer();
    answer.afterWrite = () => {
      throw Object.assign(new Error("made-up broken pipe"), { code: "EPIPE" });
    };
    await sendHistoryFile(answer, async () => fileOf([]));
    expect([answer.destroyed, answer.ended]).toEqual([true, false]);
    const lines = write.mock.calls.map(([line]) => String(line));
    expect(lines.find((line) => line.includes("history_download_failed"))).toContain('"code":"EPIPE"');
    expect(lines.some((line) => line.includes("database_error"))).toBe(false);
  });

  it("sends an error answer as JSON, and a thrown error as 503", async () => {
    const refused = new FakeAnswer();
    await sendHistoryFile(refused, async () => ({ status: 404, body: { error: { code: "not_found", message: "Not found." } } }));
    expect(refused.sent).toEqual({ status: 404, body: { error: { code: "not_found", message: "Not found." } } });
    const failed = new FakeAnswer();
    await sendHistoryFile(failed, async () => Promise.reject(new Error("made-up outage")));
    expect(failed.sent?.status).toBe(503);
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
