import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { filersOf, makePeople, makePolicies, makeTenants, type Person } from "./made-up-data.js";
import { can, isRole, ROLES } from "./roles.js";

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
