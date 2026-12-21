import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, test } from "vitest";
import { AUDIT_FIELDS } from "./audit.js";
import { CAUSES } from "./claims.js";
import { CONDITION_MOVES } from "./conditions.js";
import {
  assignersOf,
  COVER,
  filersOf,
  makeAuditEntries,
  bodySha256,
  CORRECTION_TEXT,
  makeConditions,
  makeNotes,
  makePeople,
  makePolicies,
  makeTemplates,
  makeTenants,
  NOTE_TEXTS,
  ownersOf,
  type Person,
  STARTER_TEMPLATES,
  stageFor,
} from "./made-up-data.js";
import { can, isRole, ROLES } from "./roles.js";
import { STAGES } from "./stages.js";

const size = { tenants: 7, policiesPerTenant: 20 };
const everything = () => makeTenants(size).map((tenant) => ({ tenant, ...makePolicies(tenant, size) }));

test("the same size always gives the same data", () => {
  expect(everything()).toEqual(everything());
});

test("every number and name exists once", () => {
  const tenants = makeTenants(size);
  expect(new Set(tenants.map(({ name }) => name)).size).toBe(7);
  const policies = everything().flatMap((item) => item.policies);
  expect(new Set(policies.map(({ id }) => id)).size).toBe(140);
  const claims = everything().flatMap((item) => item.claims);
  expect(new Set(claims.map(({ id }) => id)).size).toBe(claims.length);
});

test("every claim belongs to a policy of the same tenant", () => {
  for (const { tenant, policies, claims } of everything()) {
    expect(claims.length).toBeGreaterThan(0);
    for (const claim of claims) {
      expect(claim.tenantId).toBe(tenant.id);
      expect(policies.find(({ id }) => id === claim.policyId)?.tenantId).toBe(tenant.id);
    }
  }
});

test("every tenant has claims of every channel", () => {
  for (const { claims } of everything()) expect(new Set(claims.map(({ channel }) => channel))).toEqual(new Set(["web", "phone", "agent"]));
});

test("exactly the approved and rejected claims have a day of decision, after the report", () => {
  for (const { claims } of everything()) {
    for (const { status, reportedOn, decidedOn } of claims) {
      expect(decidedOn !== null).toBe(status === "approved" || status === "rejected");
      if (decidedOn) expect(decidedOn > reportedOn).toBe(true);
    }
  }
});

test("every claim has a day of the loss on or before its report, a cause of the list and a place of 1 to 200 characters", () => {
  for (const { claims } of everything()) {
    for (const { incidentOn, reportedOn, cause, incidentPlace } of claims) {
      expect(incidentOn <= reportedOn).toBe(true);
      expect(CAUSES).toContain(cause);
      expect([...incidentPlace].length).toBeGreaterThanOrEqual(1);
      expect([...incidentPlace].length).toBeLessThanOrEqual(200);
    }
  }
  const causes = new Set(everything().flatMap(({ claims }) => claims.map(({ cause }) => cause)));
  expect(causes.size).toBeGreaterThan(3);
});

test("every policy has the made-up cover of its product", () => {
  expect(COVER).toEqual({
    home: { coverLimitCents: 25_000_000, deductibleCents: 100_000 },
    auto: { coverLimitCents: 5_000_000, deductibleCents: 50_000 },
    travel: { coverLimitCents: 1_000_000, deductibleCents: 10_000 },
    pet: { coverLimitCents: 750_000, deductibleCents: 25_000 },
  });
  for (const { policies } of everything()) {
    for (const policy of policies) expect([policy.coverLimitCents, policy.deductibleCents]).toEqual([COVER[policy.product].coverLimitCents, COVER[policy.product].deductibleCents]);
  }
});

test("only the first organisation has deadlines of its own: 2 days to assign and 21 to decide", () => {
  expect(makeTenants(size).map(({ assignWithinDays, decideWithinDays }) => [assignWithinDays, decideWithinDays])).toEqual([
    [2, 21],
    ...Array.from({ length: 6 }, () => [null, null]),
  ]);
});

test("four made-up people belong to each of the first two organisations", () => {
  expect(makePeople(makeTenants(size))).toEqual([
    { id: 1, tenantId: 1, email: "jordan@example.com", name: "Jordan Example", role: "manager" },
    { id: 2, tenantId: 2, email: "riley@example.com", name: "Riley Example", role: "manager" },
    { id: 3, tenantId: 1, email: "avery@example.com", name: "Avery Example", role: "handler" },
    { id: 4, tenantId: 1, email: "morgan@example.com", name: "Morgan Example", role: "adjuster" },
    { id: 5, tenantId: 1, email: "quinn@example.com", name: "Quinn Example", role: "admin" },
    { id: 6, tenantId: 2, email: "taylor@example.com", name: "Taylor Example", role: "handler" },
    { id: 7, tenantId: 2, email: "casey@example.com", name: "Casey Example", role: "adjuster" },
    { id: 8, tenantId: 2, email: "drew@example.com", name: "Drew Example", role: "admin" },
  ]);
  expect(makePeople(makeTenants({ tenants: 1, policiesPerTenant: 1 })).map(({ email }) => email)).toEqual([
    "jordan@example.com",
    "avery@example.com",
    "morgan@example.com",
    "quinn@example.com",
  ]);
});

const insertLine = (person: Person) =>
  `SELECT ${person.id}, "id", '${person.email}', '${person.name}' FROM "tenants" WHERE "id" = ${person.tenantId} ON CONFLICT DO NOTHING;`;

test("the migration that adds the people gives databases that are already filled the first two people", () => {
  const migration = readFileSync(new URL("../migrations/0003_people.sql", import.meta.url), "utf8");
  const first = makePeople(makeTenants(size)).filter(({ id }) => id <= 2);
  expect(first).toHaveLength(2);
  for (const person of first) expect(migration).toContain(insertLine(person));
});

test("the migration that adds the filers gives databases that are already filled the newer people, and only them", () => {
  const migration = readFileSync(new URL("../migrations/0007_claim_filers.sql", import.meta.url), "utf8");
  const people = makePeople(makeTenants(size));
  const newer = people.filter(({ id }) => id >= 3);
  expect(newer.map(({ id }) => id)).toEqual([3, 4, 5, 6, 7, 8]);
  for (const person of newer) expect(migration).toContain(insertLine(person));
  for (const person of people.filter(({ id }) => id <= 2)) expect(migration).not.toContain(`'${person.email}'`);
  expect(migration.match(/INSERT INTO "people"/g)).toHaveLength(6);
});

test("every person has a known role, and each organisation has one of each", () => {
  const people = makePeople(makeTenants(size));
  for (const person of people) expect(isRole(person.role)).toBe(true);
  for (const tenantId of [1, 2]) {
    expect(
      people
        .filter((person) => person.tenantId === tenantId)
        .map(({ role }) => role)
        .toSorted(),
    ).toEqual([...ROLES].toSorted());
  }
});

test("filersOf keeps only people who may file, in id order", () => {
  const people = makePeople(makeTenants(size));
  const filers = filersOf(people.toReversed());
  expect(filers.map(({ id }) => id)).toEqual([1, 2, 3, 4, 6, 7]);
  for (const person of filers) expect(can(person.role, "claims.file")).toBe(true);
  expect(filers.some(({ role }) => role === "admin")).toBe(false);
});

test("no seeded claim has an admin as its filer", () => {
  const people = makePeople(makeTenants(size));
  const admins = people.filter(({ role }) => role === "admin").map(({ id }) => id);
  for (const tenant of makeTenants(size)) {
    const { claims } = makePolicies(tenant, size, filersOf(people.filter((person) => person.tenantId === tenant.id)));
    for (const claim of claims) expect(admins).not.toContain(claim.filedBy);
  }
});

test("the migration that adds the roles gives each made-up person their role, only in their own organisation", () => {
  const migration = readFileSync(new URL("../migrations/0008_people_roles.sql", import.meta.url), "utf8");
  const people = makePeople(makeTenants(size));
  expect(people.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  for (const { id, email, tenantId, role } of people) {
    expect(migration).toContain(`UPDATE "people" SET "role" = '${role}' WHERE "id" = ${id} AND "email" = '${email}' AND "tenant_id" = ${tenantId};`);
  }
  const updates = migration.split("\n").filter((line) => line.startsWith("UPDATE"));
  expect(updates).toHaveLength(8);
  for (const line of updates) expect(line).toContain('"tenant_id" = ');
});

test("every claim is filed by one of the tenant's people who may file, and each of them files undecided and decided claims", () => {
  const big = { tenants: 1, policiesPerTenant: 100 };
  const [tenant] = makeTenants(big);
  if (tenant === undefined) throw new Error("no tenant");
  const filers = filersOf(makePeople([tenant]));
  expect(filers).toHaveLength(3);
  const { claims } = makePolicies(tenant, big, filers);
  expect(makePolicies(tenant, big, filers).claims).toEqual(claims);
  const ids = filers.map(({ id }) => id);
  for (const claim of claims) expect(ids).toContain(claim.filedBy);
  for (const id of ids) {
    const statuses = new Set(claims.filter(({ filedBy }) => filedBy === id).map(({ status }) => status));
    expect(statuses.has("open") || statuses.has("in review")).toBe(true);
    expect(statuses.has("approved") || statuses.has("rejected")).toBe(true);
  }
});

test("claims of a tenant without people have no filer", () => {
  for (const { claims } of everything()) for (const claim of claims) expect(claim.filedBy).toBeNull();
});

test("ownersOf keeps only people who may own claims, and assignersOf only those who may assign them, in id order", () => {
  const people = makePeople(makeTenants(size)).toReversed();
  expect(ownersOf(people).map(({ id }) => id)).toEqual([3, 4, 6, 7]);
  expect(assignersOf(people).map(({ id }) => id)).toEqual([1, 2]);
  for (const person of ownersOf(people)) expect(can(person.role, "claims.own")).toBe(true);
  for (const person of assignersOf(people)) expect(can(person.role, "claims.assign")).toBe(true);
});

/** The claims and changes of owner of the first tenant with 100 policies, owned and assigned by its own people. */
function owned() {
  const big = { tenants: 1, policiesPerTenant: 100 };
  const [tenant] = makeTenants(big);
  if (tenant === undefined) throw new Error("no tenant");
  const people = makePeople([tenant]);
  const owners = ownersOf(people);
  const [manager] = assignersOf(people);
  return { tenant, big, people, owners, manager, ...makePolicies(tenant, big, filersOf(people), owners, manager) };
}

test("every owner owns claims of all four statuses, some open claims are unassigned and no decided claim is", () => {
  const { owners, claims } = owned();
  expect(owners.map(({ name }) => name)).toEqual(["Avery Example", "Morgan Example"]);
  for (const owner of owners) {
    expect(new Set(claims.filter(({ ownerId }) => ownerId === owner.id).map(({ status }) => status))).toEqual(new Set(["open", "in review", "approved", "rejected"]));
  }
  const unassigned = claims.filter(({ ownerId }) => ownerId === null);
  expect(unassigned.length).toBeGreaterThan(0);
  for (const claim of unassigned) expect(claim.status).toBe("open");
  for (const claim of claims) if (claim.ownerId !== null) expect(owners.map(({ id }) => id)).toContain(claim.ownerId);
});

test("each owned claim has one change of owner, from nobody, by the tenant's first manager at noon on the day it was reported", () => {
  const { tenant, claims, assignments, manager } = owned();
  const ownedClaims = claims.filter(({ ownerId }) => ownerId !== null);
  expect(assignments).toHaveLength(ownedClaims.length);
  for (const claim of ownedClaims) {
    expect(assignments.filter(({ claimId }) => claimId === claim.id)).toEqual([
      { id: claim.id, tenantId: tenant.id, claimId: claim.id, ownerId: claim.ownerId, assignedBy: manager?.id, assignedAt: `${claim.reportedOn}T12:00:00.000Z` },
    ]);
  }
});

test("two runs give the same owners and changes", () => {
  expect(owned()).toEqual(owned());
});

test("nothing is owned without people who may own claims, or without a manager", () => {
  const { tenant, big, people, owners } = owned();
  for (const made of [makePolicies(tenant, big, filersOf(people), [], assignersOf(people)[0]), makePolicies(tenant, big, filersOf(people), owners, undefined)]) {
    expect(made.claims.every(({ ownerId }) => ownerId === null)).toBe(true);
    expect(made.assignments).toEqual([]);
  }
  for (const { claims, assignments } of everything()) {
    expect(claims.every(({ ownerId }) => ownerId === null)).toBe(true);
    expect(assignments).toEqual([]);
  }
});

describe("the history of the seed", () => {
  const tenants = makeTenants({ tenants: 3, policiesPerTenant: 30 });
  const people = makePeople(tenants);
  const seeded = (index: number) => {
    const tenant = tenants[index];
    if (tenant === undefined) throw new Error("no such tenant");
    const own = people.filter((person) => person.tenantId === tenant.id);
    return makePolicies(tenant, { tenants: 3, policiesPerTenant: 30 }, filersOf(own), ownersOf(own), assignersOf(own)[0]);
  };

  it("files each claim with a filer by that filer at 9:00 UTC of its day, then each change of owner, then every state last", () => {
    const { claims, assignments } = seeded(0);
    const entries = makeAuditEntries(claims, assignments);
    const filings = entries.filter((entry) => entry.action === "claim.filed");
    expect(filings.map((entry) => [entry.claimId, entry.actorType, entry.actorId, entry.occurredAt])).toEqual(
      claims.filter((claim) => claim.filedBy !== null).map((claim) => [claim.id, "person", claim.filedBy, `${claim.reportedOn}T09:00:00.000Z`]),
    );
    const changes = entries.filter((entry) => entry.action === "claim.owner_changed");
    expect(changes.map((entry) => [entry.claimId, entry.actorId, entry.occurredAt, entry.oldValues, entry.newValues])).toEqual(
      assignments.map((assignment) => [assignment.claimId, assignment.assignedBy, assignment.assignedAt, { ownerId: null }, { ownerId: assignment.ownerId }]),
    );
    const states = entries.filter((entry) => entry.action === "claim.recorded");
    expect(states.map((entry) => [entry.claimId, entry.actorType, entry.actorId, entry.occurredAt])).toEqual(claims.map((claim) => [claim.id, "system", null, null]));
    expect(states.map((entry) => entry.newValues)).toEqual(
      claims.map((claim) => ({ status: claim.status, decisionNote: null, decidedOn: claim.decidedOn, decidedById: null, ownerId: claim.ownerId, stage: claim.stage })),
    );
    expect(entries.map((entry) => entry.action)).toEqual([...filings, ...changes, ...states].map((entry) => entry.action));
    expect(entries.some((entry) => entry.action === "claim.decided")).toBe(false);
    expect(filings.map((entry) => entry.newValues)).toEqual(
      claims
        .filter((claim) => claim.filedBy !== null)
        .map((claim) => expect.objectContaining({ incidentOn: claim.incidentOn, incidentPlace: claim.incidentPlace, cause: claim.cause })),
    );
  });

  it("names each claim and its tenant, keeps only the keys of each action, and never an email", () => {
    for (const index of [0, 1, 2]) {
      const { claims, assignments } = seeded(index);
      for (const entry of makeAuditEntries(claims, assignments)) {
        expect([entry.tenantId, entry.entityType, entry.entityId]).toEqual([tenants[index]?.id, "claim", String(entry.claimId)]);
        expect(Object.keys(entry.newValues)).toEqual([...AUDIT_FIELDS[entry.action]]);
        if (entry.oldValues !== null) expect(Object.keys(entry.oldValues)).toEqual([...AUDIT_FIELDS[entry.action]]);
        expect(JSON.stringify(entry)).not.toContain("@");
      }
    }
  });

  it("gives a tenant without people only the states of its claims", () => {
    const { claims, assignments } = seeded(2);
    expect(new Set(makeAuditEntries(claims, assignments).map((entry) => entry.action))).toEqual(new Set(["claim.recorded"]));
  });

  it("gives the same rows twice", () => {
    const { claims, assignments } = seeded(1);
    expect(makeAuditEntries(claims, assignments)).toEqual(makeAuditEntries([...claims].reverse(), [...assignments].reverse()));
  });
});

describe("the stages of the seed", () => {
  const FITS: Record<string, readonly string[]> = {
    open: ["filed", "gathering_evidence", "in_review"],
    "in review": ["filed", "gathering_evidence", "in_review"],
    approved: ["decided", "paying", "closed"],
    rejected: ["decided", "closed"],
  };
  const tenant = makeTenants({ tenants: 1, policiesPerTenant: 100 })[0];

  it("gives every claim a stage that fits its status, as the database checks", () => {
    if (tenant === undefined) throw new Error("no tenant");
    for (const claim of makePolicies(tenant, { tenants: 1, policiesPerTenant: 100 }).claims) expect(FITS[claim.status]).toContain(claim.stage);
  });

  it("shows every stage in an organisation of 100 policies", () => {
    if (tenant === undefined) throw new Error("no tenant");
    const stages = new Set(makePolicies(tenant, { tenants: 1, policiesPerTenant: 100 }).claims.map((claim) => claim.stage));
    expect([...stages].toSorted()).toEqual([...STAGES].toSorted());
  });

  it.each([
    ["open", 0, "filed"],
    ["open", 1, "gathering_evidence"],
    ["in review", 1, "in_review"],
    ["approved", 0, "decided"],
    ["approved", 1, "paying"],
    ["approved", 2, "closed"],
    ["rejected", 0, "decided"],
    ["rejected", 1, "closed"],
  ] as const)("gives a claim %s in round %i the stage %s", (status, round, stage) => {
    expect(stageFor(status, round)).toBe(stage);
  });
});

describe("the conditions of the seed", () => {
  const big = { tenants: 3, policiesPerTenant: 100 };
  const tenants = makeTenants(big);
  const people = makePeople(tenants);
  const library = makeTemplates(tenants, people);
  const seeded = (index: number) => {
    const tenant = tenants[index];
    if (tenant === undefined) throw new Error("no such tenant");
    const own = people.filter((person) => person.tenantId === tenant.id);
    const made = makePolicies(tenant, big, filersOf(own), ownersOf(own), assignersOf(own)[0]);
    const templates = library.filter((template) => template.tenantId === tenant.id);
    return { own, ...made, templates, conditions: makeConditions(made.claims, own, templates) };
  };
  const first = seeded(0);
  const blockers = first.conditions.filter((condition) => condition.blocking);
  const claimOf = (id: number) => first.claims.find((claim) => claim.id === id);

  it("are only in organisations with people", () => {
    expect(first.conditions.length).toBeGreaterThan(0);
    expect(seeded(1).conditions.length).toBeGreaterThan(0);
    expect(seeded(2).conditions).toEqual([]);
    for (const index of [0, 1]) for (const condition of seeded(index).conditions) expect(condition.tenantId).toBe(tenants[index]?.id);
  });

  it("show every status, and both kinds, in an organisation of 100 policies", () => {
    expect(new Set(first.conditions.map((condition) => condition.status))).toEqual(new Set(["open", "received", "cleared", "waived"]));
    expect(new Set(first.conditions.map((condition) => condition.blocking))).toEqual(new Set([true, false]));
  });

  it("give two to some claims of each status and none to others", () => {
    const counts = new Map<number, number>();
    for (const condition of first.conditions) counts.set(condition.claimId, (counts.get(condition.claimId) ?? 0) + 1);
    expect(new Set(counts.values())).toEqual(new Set([2]));
    for (const status of ["open", "in review", "approved", "rejected"]) {
      const ofStatus = first.claims.filter((claim) => claim.status === status);
      expect(ofStatus.some((claim) => counts.has(claim.id))).toBe(true);
      expect(ofStatus.some((claim) => !counts.has(claim.id))).toBe(true);
    }
  });

  it("never leave an approved claim with a blocking one open or received, and use both cleared and waived on them", () => {
    const onApproved = blockers.filter((condition) => claimOf(condition.claimId)?.status === "approved");
    expect(onApproved.length).toBeGreaterThan(0);
    for (const condition of onApproved) expect(["cleared", "waived"]).toContain(condition.status);
    expect(new Set(onApproved.map((condition) => condition.status))).toEqual(new Set(["cleared", "waived"]));
    const undecided = blockers.filter((condition) => ["open", "in review"].includes(claimOf(condition.claimId)?.status ?? ""));
    expect(undecided.some((condition) => condition.status === "open" || condition.status === "received")).toBe(true);
  });

  it("give every waived one a note and no other one, and a version that fits its one move by a person who may make it", () => {
    for (const condition of first.conditions) {
      expect(condition.statusNote === null).toBe(condition.status !== "waived");
      if (condition.status === "open") {
        expect([condition.version, condition.movedBy, condition.movedAt]).toEqual([1, null, null]);
        continue;
      }
      const move = CONDITION_MOVES.find((item) => item.from === "open" && item.to === condition.status);
      const mover = first.own.find((person) => person.id === condition.movedBy);
      expect(condition.version).toBe(2);
      expect(move !== undefined && mover !== undefined && can(mover.role, move.permission)).toBe(true);
    }
  });

  it("are added by a person who may manage them, after the owner was assigned and before any decision", () => {
    for (const condition of first.conditions) {
      const claim = claimOf(condition.claimId);
      const creator = first.own.find((person) => person.id === condition.createdBy);
      expect(creator !== undefined && can(creator.role, "conditions.manage")).toBe(true);
      expect(condition.ownerId).toBe(claim?.ownerId);
      const assigned = first.assignments.find((assignment) => assignment.claimId === condition.claimId);
      if (assigned !== undefined) expect(condition.createdAt > assigned.assignedAt).toBe(true);
      if (claim?.decidedOn !== null && claim?.decidedOn !== undefined) expect((condition.movedAt ?? condition.createdAt).slice(0, 10) <= claim.decidedOn).toBe(true);
    }
  });

  it("write each condition's history with exactly the keys of each action, added then moved, before the states", () => {
    const entries = makeAuditEntries(first.claims, first.assignments, first.conditions);
    const ofConditions = entries.filter((entry) => entry.entityType === "condition");
    expect(ofConditions).toHaveLength(first.conditions.length + first.conditions.filter((condition) => condition.status !== "open").length);
    for (const entry of ofConditions) {
      expect(Object.keys(entry.newValues)).toEqual([...AUDIT_FIELDS[entry.action]]);
      if (entry.oldValues !== null) expect(Object.keys(entry.oldValues)).toEqual([...AUDIT_FIELDS[entry.action]]);
    }
    const actions = entries.map((entry) => entry.action);
    expect(actions.lastIndexOf("claim.owner_changed")).toBeLessThan(actions.indexOf("condition.added"));
    expect(actions.lastIndexOf("condition.status_changed")).toBeLessThan(actions.indexOf("claim.recorded"));
    for (const condition of first.conditions) {
      const own = ofConditions.filter((entry) => entry.entityId === String(condition.id));
      expect(own.map((entry) => entry.action)).toEqual(condition.status === "open" ? ["condition.added"] : ["condition.added", "condition.status_changed"]);
      expect(own[1]?.oldValues).toEqual(own[1] === undefined ? undefined : { title: condition.title, status: "open", statusNote: null });
      expect(own[1]?.newValues).toEqual(own[1] === undefined ? undefined : { title: condition.title, status: condition.status, statusNote: condition.statusNote });
    }
  });

  it("write the history of a claim with two conditions in the order it happened, same moments by condition", () => {
    const claim = first.claims[0];
    if (claim === undefined) throw new Error("no claim");
    const base = { tenantId: claim.tenantId, claimId: claim.id, reason: "Made-up reason", blocking: true, ownerId: null, dueOn: "2026-12-31", createdBy: 1, version: 2, templateId: 1 } as const;
    const police = { ...base, id: 21, title: "Police report", status: "cleared" as const, statusNote: null, createdAt: "2026-03-01T13:00:00.000Z", movedBy: 2, movedAt: "2026-03-03T13:00:00.000Z" };
    const estimate = { ...base, id: 20, title: "Repair estimate", status: "received" as const, statusNote: null, createdAt: "2026-03-02T13:00:00.000Z", movedBy: 2, movedAt: "2026-03-03T13:00:00.000Z" };
    const steps = (conditions: (typeof police | typeof estimate)[]) =>
      makeAuditEntries([claim], [], conditions)
        .filter((entry) => entry.entityType === "condition")
        .map((entry) => `${entry.action} ${entry.entityId}`);
    const expected = ["condition.added 21", "condition.added 20", "condition.status_changed 20", "condition.status_changed 21"];
    expect(steps([police, estimate])).toEqual(expected);
    expect(steps([estimate, police])).toEqual(expected);
    // An add and a move of the same moment keep the add first.
    const same = { ...police, movedAt: police.createdAt };
    expect(steps([same])).toEqual(["condition.added 21", "condition.status_changed 21"]);
  });

  it("give the same conditions twice", () => {
    expect(seeded(0).conditions).toEqual(first.conditions);
  });

  it("copy the title, reason and kind of their organisation's library entry of the same title, due its days after the report", () => {
    for (const index of [0, 1]) {
      const made = seeded(index);
      for (const condition of made.conditions) {
        const entry = made.templates.find((template) => template.id === condition.templateId);
        const claim = made.claims.find((item) => item.id === condition.claimId);
        expect(entry?.tenantId).toBe(condition.tenantId);
        expect([condition.title, condition.reason, condition.blocking]).toEqual([entry?.title, entry?.reason, entry?.blocking]);
        const due = new Date(Date.parse(`${claim?.reportedOn}T00:00:00.000Z`) + (entry?.dueInDays ?? 0) * 86_400_000).toISOString().slice(0, 10);
        expect(condition.dueOn).toBe(due);
      }
    }
  });

  it("write the library entry each condition started from into its adding", () => {
    const entries = makeAuditEntries(first.claims, first.assignments, first.conditions, first.templates);
    for (const condition of first.conditions) {
      const added = entries.find((entry) => entry.action === "condition.added" && entry.entityId === String(condition.id));
      expect(added?.newValues.templateId).toBe(condition.templateId);
    }
  });

  it("refuse a title the organisation's library lacks", () => {
    expect(() => makeConditions(first.claims, first.own, [])).toThrow("has no entry");
  });
});

describe("the library of the seed", () => {
  const big = { tenants: 5, policiesPerTenant: 10 };
  const tenants = makeTenants(big);
  const people = makePeople(tenants);
  const templates = makeTemplates(tenants, people);

  it("gives the ten starter entries to each organisation with people, none elsewhere, with ids 1 to 20", () => {
    expect(templates.map((template) => template.id)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(templates.filter((template) => template.tenantId === 1).map((template) => template.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(templates.filter((template) => template.tenantId === 2).map((template) => template.id)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(templates.filter((template) => template.tenantId > 2)).toEqual([]);
    for (const tenantId of [1, 2]) {
      const own = templates.filter((template) => template.tenantId === tenantId);
      expect(own.map(({ title, reason, blocking, dueInDays, active }) => ({ title, reason, blocking, dueInDays, active }))).toEqual(STARTER_TEMPLATES);
      expect(own.filter((template) => !template.active).map((template) => template.title)).toEqual(["Proof of ownership"]);
      expect(new Set(own.map((template) => template.createdAt))).toEqual(new Set(["2025-01-01T08:00:00.000Z"]));
    }
  });

  it("keeps the limits of the database, and one title per organisation in any letter case", () => {
    for (const template of STARTER_TEMPLATES) {
      expect([...template.title].length).toBeLessThanOrEqual(120);
      expect([...template.reason].length).toBeLessThanOrEqual(1_000);
      expect(template.dueInDays === null || (template.dueInDays >= 1 && template.dueInDays <= 365)).toBe(true);
    }
    expect(new Set(STARTER_TEMPLATES.map((template) => template.title.toLowerCase())).size).toBe(STARTER_TEMPLATES.length);
  });

  it("writes one adding of each entry by the system, for no claim, with exactly its keys, after the states", () => {
    const own = templates.filter((template) => template.tenantId === 1);
    const entries = makeAuditEntries([], [], [], own);
    expect(entries.map((entry) => entry.entityId)).toEqual(own.map((template) => String(template.id)));
    for (const entry of entries) {
      expect(entry).toMatchObject({ tenantId: 1, actorType: "system", actorId: null, action: "template.added", entityType: "template", claimId: null, oldValues: null, occurredAt: null });
      expect(Object.keys(entry.newValues)).toEqual([...AUDIT_FIELDS["template.added"]]);
    }
    expect(entries.at(-1)?.newValues).toEqual({ title: "Proof of ownership", reason: STARTER_TEMPLATES.at(-1)?.reason, blocking: true, dueInDays: 14, active: false });
  });
});

describe("the notes of the seed", () => {
  const big = { tenants: 3, policiesPerTenant: 100 };
  const tenants = makeTenants(big);
  const people = makePeople(tenants);
  const library = makeTemplates(tenants, people);
  const seeded = (index: number) => {
    const tenant = tenants[index];
    if (tenant === undefined) throw new Error("no such tenant");
    const own = people.filter((person) => person.tenantId === tenant.id);
    const made = makePolicies(tenant, big, filersOf(own), ownersOf(own), assignersOf(own)[0]);
    const templates = library.filter((template) => template.tenantId === tenant.id);
    const conditions = makeConditions(made.claims, own, templates);
    return { own, ...made, templates, conditions, notes: makeNotes(made.claims, own) };
  };
  const first = seeded(0);

  it("are the same on every call, and only in organisations with people", () => {
    expect(makeNotes(first.claims, first.own)).toEqual(first.notes);
    expect(first.notes.length).toBeGreaterThan(0);
    expect(seeded(1).notes.length).toBeGreaterThan(0);
    expect(seeded(2).notes).toEqual([]);
  });

  it("go on a third of the claims, with a second note on every sixth", () => {
    const claimsWithNotes = new Set(first.notes.map((note) => note.claimId));
    expect(claimsWithNotes.size).toBe(Math.ceil(first.claims.length / 3));
    expect(first.notes).toHaveLength(Math.ceil(first.claims.length / 3) + Math.ceil(first.claims.length / 6));
  });

  it("are written by a person of the note's organisation who may add notes", () => {
    for (const index of [0, 1]) {
      const { own, notes } = seeded(index);
      for (const note of notes) {
        const author = own.find((person) => person.id === note.authorId);
        expect(author?.tenantId).toBe(note.tenantId);
        expect(author !== undefined && can(author.role, "notes.add")).toBe(true);
      }
    }
  });

  it("hold one correction in each organisation with people, of an earlier note of the same claim, by someone else", () => {
    for (const index of [0, 1]) {
      const { notes } = seeded(index);
      const corrections = notes.filter((note) => note.correctsId !== null);
      expect(corrections).toHaveLength(1);
      const [correction] = corrections;
      const corrected = notes.find((note) => note.id === correction?.correctsId);
      expect(corrected?.claimId).toBe(correction?.claimId);
      expect(corrected !== undefined && correction !== undefined && corrected.id < correction.id).toBe(true);
      expect(corrected?.authorId).not.toBe(correction?.authorId);
      expect(correction?.body).toBe(CORRECTION_TEXT);
    }
  });

  it("keep the limits of the database and are made up", () => {
    for (const note of first.notes) {
      expect([...note.body].length).toBeLessThanOrEqual(2_000);
      expect(note.body).toMatch(/^Made-up /);
    }
    expect(new Set(first.notes.map((note) => note.body))).toEqual(new Set([...NOTE_TEXTS, CORRECTION_TEXT, "Made-up note: checked the file; nothing is missing for now."]));
  });

  it("write one adding of each note by its author, with exactly the keys of its action and the hash of its text", () => {
    const entries = makeAuditEntries(first.claims, first.assignments, first.conditions, first.templates, first.notes).filter((entry) => entry.action === "note.added");
    expect(entries).toHaveLength(first.notes.length);
    for (const note of first.notes) {
      const entry = entries.find((row) => row.entityId === String(note.id));
      expect(entry).toMatchObject({ tenantId: note.tenantId, actorType: "person", actorId: note.authorId, entityType: "note", claimId: note.claimId, oldValues: null, occurredAt: note.createdAt });
      expect(Object.keys(entry?.newValues ?? {})).toEqual([...AUDIT_FIELDS["note.added"]]);
      expect(entry?.newValues).toEqual({ correctsId: note.correctsId, bodySha256: createHash("sha256").update(note.body, "utf8").digest("hex") });
      expect(JSON.stringify(entry)).not.toContain(note.body);
    }
    // An emoji is hashed by its UTF-8 bytes, as PostgreSQL's convert_to gives them.
    expect(bodySha256("🌧")).toBe(createHash("sha256").update(Buffer.from([0xf0, 0x9f, 0x8c, 0xa7])).digest("hex"));
  });

  it("write the history of a claim with conditions and notes in the order it happened, conditions first at one moment", () => {
    const entries = makeAuditEntries(first.claims, first.assignments, first.conditions, first.templates, first.notes);
    const claim = first.claims[0];
    const rows = entries.filter((entry) => entry.claimId === claim?.id && entry.occurredAt !== null);
    const moments = rows.map((entry) => Date.parse(entry.occurredAt ?? ""));
    expect(moments).toEqual(moments.toSorted((one, other) => one - other));
    expect(rows.map((entry) => entry.action)).toContain("note.added");
    expect(rows.map((entry) => entry.action)).toContain("condition.added");
    const sameMoment = makeAuditEntries(
      first.claims,
      [],
      first.conditions.filter((condition) => condition.claimId === claim?.id).map((condition) => ({ ...condition, createdAt: "2026-07-01T15:00:00.000Z", movedBy: null, movedAt: null })),
      [],
      first.notes.filter((note) => note.claimId === claim?.id).map((note) => ({ ...note, createdAt: "2026-07-01T15:00:00.000Z" })),
    ).filter((entry) => entry.occurredAt !== null && entry.action !== "claim.filed");
    expect(sameMoment.map((entry) => entry.action)).toEqual(["condition.added", "condition.added", "note.added", "note.added"]);
  });
});
