import { Readable } from "node:stream";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { createAttemptLimiter } from "./auth/attempts.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./auth/local-cognito.js";
import { createAuthRoutes } from "./auth/routes.js";
import { createTokenChecks } from "./auth/token-checks.js";
import type { Claim, ClaimStore } from "./claims.js";
import type { ConditionTemplate } from "./condition-library.js";
import type { TemplateStore } from "./condition-library-store.js";
import type { ConditionStore } from "./condition-store.js";
import type { Condition } from "./conditions.js";
import { type ClaimDocument, createUploadGate, type DocumentStore } from "./documents/documents.js";
import type { FileStore } from "./documents/file-store.js";
import type { HistoryStore } from "./history.js";
import type { ClaimNote, NoteStore } from "./notes.js";
import type { FindOrganisation, Membership } from "./organisations.js";
import type { Role } from "./roles.js";
import type { TaskStore } from "./tasks.js";

/** When on, `can` refuses `claims.view` to every role, so the read routes show that they really ask for it. */
const refuseView = vi.hoisted(() => ({ on: false }));

vi.mock("./roles.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./roles.js")>();
  return {
    ...actual,
    can: (role: Role, permission: Parameters<typeof actual.can>[1]) => (refuseView.on && permission === "claims.view" ? false : actual.can(role, permission)),
  };
});

const UMBRELLA = { id: 1, name: "Umbrella & Sons" };

/** One made-up person of each role, all in organisation 1. */
const PEOPLE: Record<Role, { email: string; membership: Membership }> = {
  handler: { email: "avery@example.com", membership: { ...UMBRELLA, role: "handler", personId: 3 } },
  adjuster: { email: "morgan@example.com", membership: { ...UMBRELLA, role: "adjuster", personId: 4 } },
  manager: { email: "jordan@example.com", membership: { ...UMBRELLA, role: "manager", personId: 1 } },
  admin: { email: "quinn@example.com", membership: { ...UMBRELLA, role: "admin", personId: 5 } },
};

const DOCUMENT_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

/** Claim 4 of organisation 1, open, with no known filer, so every role that may decide can. */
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

/** Condition 9 of claim 4, open. */
const CONDITION: Condition = {
  id: 9,
  claimId: 4,
  title: "Vet or doctor's invoice",
  reason: "Shows the treatment and what it cost.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: null,
  owner: null,
  dueOn: null,
  createdBy: "Avery Example",
  createdOn: "2026-12-01",
  version: 1,
  templateId: null,
  documents: [],
};

/** Entry 7 of the library of organisation 1, at version 1. */
const TEMPLATE: ConditionTemplate = { id: 7, title: "Made-up survey report", reason: "A made-up survey.", blocking: true, dueInDays: 10, active: true, version: 1 };

/** Note 11 of claim 4, by the manager. */
const NOTE: ClaimNote = { id: 11, claimId: 4, body: "Made-up note: called the holder.", authorId: 1, author: "Jordan Example", createdAt: "2026-12-20T09:00:00.000Z", corrects: null, corrected: false };

const DOCUMENT: ClaimDocument = { id: DOCUMENT_ID, claimId: 4, fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: PDF.length, createdAt: "2026-12-01T10:00:00.000Z" };

function fakes() {
  const findOrganisation: FindOrganisation = async (email) => Object.values(PEOPLE).find((person) => person.email === email)?.membership;
  const loadOverview = vi.fn(async () => ({ companies: [], latestClaims: [] }));
  const claims: ClaimStore = {
    list: vi.fn(async () => [CLAIM]),
    find: vi.fn(async (tenant: number, id: number) => (tenant === 1 && id === 4 ? CLAIM : undefined)),
    file: vi.fn(async () => ({ ...CLAIM, id: 501, channel: "web" })),
    decide: vi.fn(async (_tenant: number, _id: number, { status, note }: { status: "approved" | "rejected"; note: string | null }) => ({ ...CLAIM, status, decisionNote: note })),
    owners: vi.fn(async () => [{ id: 3, name: "Avery Example", role: "handler" as const }]),
    findOwner: vi.fn(async () => undefined),
    take: vi.fn(async () => ({ ...CLAIM, owner: "Avery Example", ownerId: 3, assignedBy: "Avery Example", assignedOn: "2026-12-20" })),
    assign: vi.fn(async () => ({ ...CLAIM, owner: "Morgan Example", ownerId: 4, assignedBy: "Jordan Example", assignedOn: "2026-12-20" })),
    editDetails: vi.fn(async () => ({ ...CLAIM, cause: "flood", detailsVersion: 2 })),
    moveStage: vi.fn(async () => ({ ...CLAIM, stage: "gathering_evidence" })),
  };
  const documents: DocumentStore = {
    list: vi.fn(async () => [DOCUMENT]),
    find: vi.fn(async (_tenant: number, _claim: number, id: string) => (id === DOCUMENT_ID ? DOCUMENT : undefined)),
    add: vi.fn(async () => DOCUMENT),
  };
  const history: HistoryStore = {
    list: vi.fn(async () => [
      { id: "7", action: "claim.owner_changed", actorType: "person" as const, actorId: 1, oldValues: { ownerId: null }, newValues: { ownerId: 3 }, occurredAt: new Date("2026-12-20T09:00:00Z") },
    ]),
    listForward: vi.fn(async () => [
      { id: "7", action: "claim.owner_changed", actorType: "person" as const, actorId: 1, oldValues: { ownerId: null }, newValues: { ownerId: 3 }, occurredAt: new Date("2026-12-20T09:00:00Z") },
    ]),
    documents: vi.fn(async () => [
      { id: DOCUMENT_ID, fileName: "made-up.pdf", contentType: "application/pdf" as const, sizeBytes: PDF.length, createdAt: "2026-12-01T10:00:00.000000Z", uploadedBy: "Avery Example" },
    ]),
    names: vi.fn(async () => [
      { id: 1, name: "Jordan Example" },
      { id: 3, name: "Avery Example" },
    ]),
  };
  const conditions: ConditionStore = {
    list: vi.fn(async () => [CONDITION]),
    find: vi.fn(async () => CONDITION),
    owners: vi.fn(async () => [{ id: 3, name: "Avery Example", role: "handler" as const }]),
    add: vi.fn(async () => CONDITION),
    change: vi.fn(async () => ({ ...CONDITION, ownerId: 3, owner: "Avery Example", version: 2 })),
    move: vi.fn(async () => ({ ...CONDITION, status: "received", version: 2 })),
    link: vi.fn(async () => ({ ...CONDITION, status: "received", version: 2 })),
    unlink: vi.fn(async () => ({ ...CONDITION, version: 2 })),
    findLink: vi.fn(async () => ({ removed: false })),
    hasDocument: vi.fn(async () => true),
  };
  const templates: TemplateStore = {
    list: vi.fn(async () => [TEMPLATE]),
    find: vi.fn(async () => TEMPLATE),
    add: vi.fn(async () => TEMPLATE),
    change: vi.fn(async () => ({ ...TEMPLATE, active: false, version: 2 })),
    count: vi.fn(async () => 1),
    titleTaken: vi.fn(async () => false),
  };
  const tasks: TaskStore = {
    list: vi.fn(async () => ({ counts: { all: 0, overdue: 0, condition: 0, deadline: 0, unassigned: 0, review: 0 }, tasks: [] })),
  };
  const notes: NoteStore = {
    list: vi.fn(async () => [NOTE]),
    find: vi.fn(async () => NOTE),
    add: vi.fn(async () => ({ ...NOTE, id: 12 })),
  };
  const files: FileStore = {
    put: vi.fn(async () => undefined),
    open: vi.fn(async () => Readable.from([PDF])),
    remove: vi.fn(async () => undefined),
  };
  const local = createLocalCognito({});
  const auth = createAuthRoutes({
    provider: local.provider,
    checks: createTokenChecks(local.pool, local.keys),
    secureCookies: false,
    perEmail: createAttemptLimiter({ limit: 100, windowMs: 60_000 }),
    findOrganisation,
  });
  const app = createApp({
    checkDatabase: async () => true,
    loadOverview: async () => ({ companies: [], latestClaims: [] }),
    auth,
    organisations: { find: findOrganisation, loadOverview },
    claims,
    documents: { store: documents, files, gate: createUploadGate() },
    history,
    conditions,
    templates,
    tasks,
    notes,
  });
  return { app, loadOverview, claims, documents, files, history, conditions, templates, tasks, notes };
}

type App = ReturnType<typeof fakes>["app"];

async function signIn(app: App, email: string) {
  const res = await request(app).post("/api/v1/auth/sign-in").send({ email, password: LOCAL_PASSWORD });
  const header: unknown = res.headers["set-cookie"];
  const pairs = (Array.isArray(header) ? header.map(String) : []).map((line) => line.split(";")[0] ?? "");
  const csrf = pairs.find((pair) => pair.startsWith("rainy_day_csrf="))?.slice("rainy_day_csrf=".length) ?? "";
  return { cookie: pairs.join("; "), csrf };
}

const BASE = "/api/v1/organisations/:organisationId";
const DOCUMENTS = `${BASE}/claims/:claimId/documents`;
const CONDITIONS = `${BASE}/claims/:claimId/conditions`;
const TEMPLATES = `${BASE}/condition-templates`;
const NOTES = `${BASE}/claims/:claimId/notes`;

/** Every organisation route, with how to call it for organisation 1, claim 4 and the one document. */
const ROUTES: { method: "get" | "post" | "patch" | "delete"; path: string; call: (app: App, session: { cookie: string; csrf: string }) => request.Test }[] = [
  { method: "get", path: `${BASE}/overview`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/overview").set("Cookie", cookie) },
  { method: "get", path: `${BASE}/claims`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims").set("Cookie", cookie) },
  { method: "get", path: `${BASE}/claims/:claimId`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4").set("Cookie", cookie) },
  {
    method: "post",
    path: `${BASE}/claims`,
    call: (app, { cookie, csrf }) =>
      request(app).post("/api/v1/organisations/1/claims").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ policyNumber: "RD-00000004", description: "Made-up flood", amountCents: 100 }),
  },
  {
    method: "post",
    path: `${BASE}/claim-filings`,
    call: (app, { cookie, csrf }) =>
      request(app)
        .post("/api/v1/organisations/1/claim-filings")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrf)
        .send({ policyNumber: "RD-00000004", description: "Made-up flood", amountCents: 100, incidentOn: "2026-07-01", incidentPlace: "At home", cause: "flood" }),
  },
  {
    method: "patch",
    path: `${BASE}/claims/:claimId`,
    call: (app, { cookie, csrf }) => request(app).patch("/api/v1/organisations/1/claims/4").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ detailsVersion: 1, cause: "flood" }),
  },
  {
    method: "post",
    path: `${BASE}/claims/:claimId/approve`,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/approve").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({}),
  },
  {
    method: "post",
    path: `${BASE}/claims/:claimId/reject`,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/reject").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({}),
  },
  { method: "get", path: `${BASE}/claim-owners`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claim-owners").set("Cookie", cookie) },
  {
    method: "post",
    path: `${BASE}/claims/:claimId/take`,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/take").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({}),
  },
  {
    method: "post",
    path: `${BASE}/claims/:claimId/assign`,
    call: (app, { cookie, csrf }) =>
      request(app).post("/api/v1/organisations/1/claims/4/assign").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ ownerId: 4, currentOwnerId: null }),
  },
  {
    method: "post",
    path: `${BASE}/claims/:claimId/stage`,
    call: (app, { cookie, csrf }) =>
      request(app).post("/api/v1/organisations/1/claims/4/stage").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ stage: "gathering_evidence", currentStage: "filed" }),
  },
  { method: "get", path: DOCUMENTS, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4/documents").set("Cookie", cookie) },
  {
    method: "post",
    path: DOCUMENTS,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/documents").set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf"),
  },
  {
    method: "get",
    path: `${DOCUMENTS}/:documentId/content`,
    call: (app, { cookie }) => request(app).get(`/api/v1/organisations/1/claims/4/documents/${DOCUMENT_ID}/content`).set("Cookie", cookie),
  },
  { method: "get", path: `${BASE}/claims/:claimId/history`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4/history").set("Cookie", cookie) },
  {
    method: "get",
    path: `${BASE}/claims/:claimId/history/download`,
    call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4/history/download").set("Cookie", cookie),
  },
  { method: "get", path: CONDITIONS, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4/conditions").set("Cookie", cookie) },
  {
    method: "post",
    path: CONDITIONS,
    call: (app, { cookie, csrf }) =>
      request(app)
        .post("/api/v1/organisations/1/claims/4/conditions")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrf)
        .send({ title: "Vet or doctor's invoice", reason: "Shows the treatment and what it cost.", blocking: true }),
  },
  {
    method: "patch",
    path: `${CONDITIONS}/:conditionId`,
    call: (app, { cookie, csrf }) => request(app).patch("/api/v1/organisations/1/claims/4/conditions/9").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ version: 1, ownerId: 3 }),
  },
  {
    method: "post",
    path: `${CONDITIONS}/:conditionId/status`,
    call: (app, { cookie, csrf }) =>
      request(app)
        .post("/api/v1/organisations/1/claims/4/conditions/9/status")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrf)
        .send({ status: "received", currentStatus: "open", version: 1 }),
  },
  {
    method: "post",
    path: `${CONDITIONS}/:conditionId/documents`,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/conditions/9/documents").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ documentId: DOCUMENT_ID }),
  },
  {
    method: "delete",
    path: `${CONDITIONS}/:conditionId/documents/:linkId`,
    call: (app, { cookie, csrf }) => request(app).delete("/api/v1/organisations/1/claims/4/conditions/9/documents/5").set("Cookie", cookie).set("X-CSRF-Token", csrf),
  },
  { method: "get", path: TEMPLATES, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/condition-templates").set("Cookie", cookie) },
  {
    method: "post",
    path: TEMPLATES,
    call: (app, { cookie, csrf }) =>
      request(app)
        .post("/api/v1/organisations/1/condition-templates")
        .set("Cookie", cookie)
        .set("X-CSRF-Token", csrf)
        .send({ title: "Made-up survey report", reason: "A made-up survey.", blocking: true, dueInDays: 10 }),
  },
  {
    method: "patch",
    path: `${TEMPLATES}/:templateId`,
    call: (app, { cookie, csrf }) => request(app).patch("/api/v1/organisations/1/condition-templates/7").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ version: 1, active: false }),
  },
  { method: "get", path: `${BASE}/tasks`, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/tasks").set("Cookie", cookie) },
  { method: "get", path: NOTES, call: (app, { cookie }) => request(app).get("/api/v1/organisations/1/claims/4/notes").set("Cookie", cookie) },
  {
    method: "post",
    path: NOTES,
    call: (app, { cookie, csrf }) => request(app).post("/api/v1/organisations/1/claims/4/notes").set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ body: "Made-up note." }),
  },
];

const nameOf = (route: { method: string; path: string }) => `${route.method.toUpperCase()} ${route.path}`;

/** The status each role gets at each route, written out rather than read from the map. */
const EXPECTED: Record<string, Record<Role, number>> = {
  [`GET ${BASE}/overview`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${BASE}/claims`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${BASE}/claims/:claimId`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`POST ${BASE}/claims`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
  [`POST ${BASE}/claim-filings`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
  [`PATCH ${BASE}/claims/:claimId`]: { handler: 200, adjuster: 200, manager: 200, admin: 403 },
  [`POST ${BASE}/claims/:claimId/approve`]: { handler: 403, adjuster: 200, manager: 200, admin: 403 },
  [`POST ${BASE}/claims/:claimId/reject`]: { handler: 403, adjuster: 200, manager: 200, admin: 403 },
  [`GET ${BASE}/claim-owners`]: { handler: 403, adjuster: 403, manager: 200, admin: 403 },
  [`POST ${BASE}/claims/:claimId/take`]: { handler: 200, adjuster: 200, manager: 403, admin: 403 },
  [`POST ${BASE}/claims/:claimId/assign`]: { handler: 403, adjuster: 403, manager: 200, admin: 403 },
  [`POST ${BASE}/claims/:claimId/stage`]: { handler: 200, adjuster: 200, manager: 200, admin: 403 },
  [`GET ${DOCUMENTS}`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`POST ${DOCUMENTS}`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
  [`GET ${DOCUMENTS}/:documentId/content`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${BASE}/claims/:claimId/history`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${BASE}/claims/:claimId/history/download`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${CONDITIONS}`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`POST ${CONDITIONS}`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
  [`PATCH ${CONDITIONS}/:conditionId`]: { handler: 200, adjuster: 200, manager: 200, admin: 403 },
  [`POST ${CONDITIONS}/:conditionId/status`]: { handler: 200, adjuster: 200, manager: 200, admin: 403 },
  [`POST ${CONDITIONS}/:conditionId/documents`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
  [`DELETE ${CONDITIONS}/:conditionId/documents/:linkId`]: { handler: 200, adjuster: 200, manager: 200, admin: 403 },
  [`GET ${TEMPLATES}`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`POST ${TEMPLATES}`]: { handler: 403, adjuster: 403, manager: 201, admin: 201 },
  [`PATCH ${TEMPLATES}/:templateId`]: { handler: 403, adjuster: 403, manager: 200, admin: 200 },
  [`GET ${BASE}/tasks`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`GET ${NOTES}`]: { handler: 200, adjuster: 200, manager: 200, admin: 200 },
  [`POST ${NOTES}`]: { handler: 201, adjuster: 201, manager: 201, admin: 403 },
};

/** The organisation routes `createApp` registers, as "METHOD path". */
function registeredRoutes(app: App): string[] {
  const names: string[] = [];
  for (const layer of app.router.stack) {
    const route = layer.route;
    if (route === undefined || !route.path.startsWith("/api/v1/organisations")) continue;
    for (const method of new Set(route.stack.map((step) => step.method))) names.push(`${method.toUpperCase()} ${route.path}`);
  }
  return names;
}

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  refuseView.on = false;
  vi.restoreAllMocks();
});

describe("every role on every organisation route", () => {
  it("has every organisation route of the app in its table", () => {
    const { app } = fakes();
    expect(registeredRoutes(app).toSorted()).toEqual(ROUTES.map(nameOf).toSorted());
    expect(Object.keys(EXPECTED).toSorted()).toEqual(ROUTES.map(nameOf).toSorted());
  });

  for (const route of ROUTES) {
    it.each(Object.keys(PEOPLE) as Role[])(`${nameOf(route)} as a %s`, async (role) => {
      const { app } = fakes();
      const res = await route.call(app, await signIn(app, PEOPLE[role].email));
      const expected = EXPECTED[nameOf(route)]?.[role];
      expect(res.status).toBe(expected);
      if (expected === 403) expect(res.body).toEqual({ error: { code: "not_permitted", message: "Your role does not allow this." } });
    });
  }
});

describe("the edit of the incident details", () => {
  it("changes nothing for an admin", async () => {
    const { app, claims } = fakes();
    const route = ROUTES.find((item) => item.method === "patch" && item.path === `${BASE}/claims/:claimId`);
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.status).toBe(403);
    expect(claims.editDetails).not.toHaveBeenCalled();
    expect(claims.find).not.toHaveBeenCalled();
  });
});

describe("the move of a stage", () => {
  it("changes nothing for an admin", async () => {
    const { app, claims } = fakes();
    const route = ROUTES.find((item) => item.path.endsWith("/stage"));
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.status).toBe(403);
    expect(claims.moveStage).not.toHaveBeenCalled();
    expect(claims.find).not.toHaveBeenCalled();
  });
});

describe("the conditions", () => {
  it.each(["post", "patch", "status"])("change nothing for an admin, by %s", async (kind) => {
    const { app, conditions, claims } = fakes();
    const route = ROUTES.find((item) =>
      kind === "status" ? item.path.endsWith("/status") : item.method === kind && item.path.startsWith(CONDITIONS) && !item.path.endsWith("/status"),
    );
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.status).toBe(403);
    for (const method of [conditions.add, conditions.change, conditions.move, conditions.find, conditions.list, claims.find]) expect(method).not.toHaveBeenCalled();
  });

  it.each(["post", "delete"] as const)("link and remove no document for an admin, by %s", async (method) => {
    const { app, conditions, claims } = fakes();
    const route = ROUTES.find((item) => item.method === method && item.path.startsWith(`${CONDITIONS}/:conditionId/documents`));
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.status).toBe(403);
    for (const call of [conditions.link, conditions.unlink, conditions.findLink, conditions.hasDocument, conditions.find, claims.find]) expect(call).not.toHaveBeenCalled();
  });

  it("give the list of possible owners only to a role that may change conditions", async () => {
    const { app, conditions } = fakes();
    const route = ROUTES.find((item) => item.method === "get" && item.path === CONDITIONS);
    const admin = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(admin?.body.owners).toEqual([]);
    expect(conditions.owners).not.toHaveBeenCalled();
    const handler = await route?.call(app, await signIn(app, PEOPLE.handler.email));
    expect(handler?.body.owners).toEqual([{ id: 3, name: "Avery Example", role: "handler" }]);
  });
});

describe("the library", () => {
  it.each(["post", "patch"] as const)("changes nothing for a handler or an adjuster, by %s", async (method) => {
    for (const role of ["handler", "adjuster"] as const) {
      const { app, templates } = fakes();
      const route = ROUTES.find((item) => item.method === method && item.path.startsWith(TEMPLATES));
      const res = await route?.call(app, await signIn(app, PEOPLE[role].email));
      expect(res?.status).toBe(403);
      for (const call of [templates.add, templates.change, templates.find, templates.count, templates.titleTaken]) expect(call).not.toHaveBeenCalled();
    }
  });

  it("is never read for another organisation", async () => {
    const { app, templates } = fakes();
    const { cookie } = await signIn(app, PEOPLE.manager.email);
    const res = await request(app).get("/api/v1/organisations/2/condition-templates").set("Cookie", cookie);
    expect(res.status).toBe(404);
    expect(templates.list).not.toHaveBeenCalled();
  });
});

describe("the tasks", () => {
  it("are worked out for every role that gets a kind, and never for an admin", async () => {
    for (const role of ["handler", "adjuster", "manager", "admin"] as const) {
      const { app, tasks } = fakes();
      const { cookie } = await signIn(app, PEOPLE[role].email);
      const res = await request(app).get("/api/v1/organisations/1/tasks").set("Cookie", cookie);
      expect(res.status).toBe(200);
      expect(tasks.list).toHaveBeenCalledTimes(role === "admin" ? 0 : 1);
    }
  });

  it("are never read for another organisation", async () => {
    const { app, tasks } = fakes();
    const { cookie } = await signIn(app, PEOPLE.manager.email);
    const res = await request(app).get("/api/v1/organisations/2/tasks").set("Cookie", cookie);
    expect(res.status).toBe(404);
    expect(tasks.list).not.toHaveBeenCalled();
  });
});

describe("the notes", () => {
  it("are added by no admin, and nothing is read or written for one", async () => {
    const { app, notes, claims } = fakes();
    const route = ROUTES.find((item) => item.method === "post" && item.path === NOTES);
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.status).toBe(403);
    for (const call of [notes.add, notes.find, notes.list, claims.find]) expect(call).not.toHaveBeenCalled();
  });

  it("are read by every role, an admin included", async () => {
    const { app } = fakes();
    const route = ROUTES.find((item) => item.method === "get" && item.path === NOTES);
    const res = await route?.call(app, await signIn(app, PEOPLE.admin.email));
    expect(res?.body).toEqual({ data: [NOTE], nextCursor: null });
  });

  it.each(["get", "post"] as const)("are never read or written for another organisation, by %s", async (method) => {
    const { app, notes, claims } = fakes();
    const { cookie, csrf } = await signIn(app, PEOPLE.manager.email);
    const address = "/api/v1/organisations/2/claims/4/notes";
    const res = method === "get" ? await request(app).get(address).set("Cookie", cookie) : await request(app).post(address).set("Cookie", cookie).set("X-CSRF-Token", csrf).send({ body: "Made-up." });
    expect(res.status).toBe(404);
    for (const call of [notes.add, notes.find, notes.list, claims.find]) expect(call).not.toHaveBeenCalled();
  });
});

describe("the read routes ask for claims.view", () => {
  // The list of possible owners asks for claims.assign instead, which the table above checks.
  const READS = ROUTES.filter((route) => route.method === "get" && !route.path.endsWith("/claim-owners"));

  it("covers the eleven read routes", () => {
    expect(READS).toHaveLength(11);
  });

  for (const route of READS) {
    it(`${nameOf(route)} answers 403 and loads nothing without it`, async () => {
      const { app, loadOverview, claims, documents, files, history, conditions, templates, tasks, notes } = fakes();
      const session = await signIn(app, PEOPLE.manager.email);
      refuseView.on = true;
      const res = await route.call(app, session);
      expect([res.status, res.body]).toEqual([403, { error: { code: "not_permitted", message: "Your role does not allow this." } }]);
      expect(loadOverview).not.toHaveBeenCalled();
      for (const method of [claims.list, claims.find, claims.file, claims.decide, claims.owners, claims.take, claims.assign, documents.list, documents.find, documents.add, files.put, files.open, files.remove, history.list, history.listForward, history.documents, history.names, conditions.list, conditions.owners, templates.list, tasks.list, notes.list, notes.find]) {
        expect(method).not.toHaveBeenCalled();
      }
    });
  }
});
