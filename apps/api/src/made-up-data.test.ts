import { expect, test } from "vitest";
import { makePolicies, makeTenants } from "./made-up-data.js";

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
