import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { makePeople, makePolicies, makeTenants } from "./made-up-data.js";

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

test("the two made-up people belong to the first two organisations", () => {
  expect(makePeople(makeTenants(size))).toEqual([
    { id: 1, tenantId: 1, email: "jordan@example.com", name: "Jordan Example" },
    { id: 2, tenantId: 2, email: "riley@example.com", name: "Riley Example" },
  ]);
  expect(makePeople(makeTenants({ tenants: 1, policiesPerTenant: 1 })).map(({ email }) => email)).toEqual(["jordan@example.com"]);
});

test("the migration that adds the people gives databases that are already filled the same people", () => {
  const migration = readFileSync(new URL("../migrations/0003_people.sql", import.meta.url), "utf8");
  for (const person of makePeople(makeTenants(size))) {
    expect(migration).toContain(`SELECT ${person.id}, "id", '${person.email}', '${person.name}' FROM "tenants" WHERE "id" = ${person.tenantId} ON CONFLICT DO NOTHING;`);
  }
});
