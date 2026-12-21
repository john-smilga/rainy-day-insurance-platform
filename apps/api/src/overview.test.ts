import { expect, test } from "vitest";
import { createOrganisationOverview, createOverview } from "./overview.js";

test("gives the companies to everyone, with no claims, and never reads the claims table", async () => {
  const asked: string[] = [];
  const load = createOverview(async (sql) => {
    asked.push(sql);
    return { rows: [{ name: "Puddle Mutual", policies: 3, claims: 0, claimedCents: 0 }] };
  });
  expect(await load()).toEqual({ companies: [{ name: "Puddle Mutual", policies: 3, claims: 0, claimedCents: 0 }], latestClaims: [] });
  expect(asked).toHaveLength(1);
  expect(asked[0]).not.toMatch(/FROM claims|JOIN claims|claims\./);
  expect(asked[0]).not.toContain("WHERE");
});

test("names each of the organisation's latest claims by its id", async () => {
  const asked: string[] = [];
  await createOrganisationOverview(async (sql) => {
    asked.push(sql);
    return { rows: [] };
  })(2);
  expect(asked.find((sql) => sql.includes("policyNumber"))).toMatch(/SELECT claims\.id,/);
});

test("gives the rows of both questions of an organisation", async () => {
  const load = createOrganisationOverview(async (sql) => ({ rows: sql.includes("policyNumber") ? [{ policyNumber: "RD-1" }] : [{ name: "Puddle Mutual" }] }));
  expect(await load(2)).toEqual({ companies: [{ name: "Puddle Mutual" }], latestClaims: [{ policyNumber: "RD-1" }] });
});

test("is empty while there are no tables, and fails for any other reason", async () => {
  const failing = (code: string) => createOverview(() => Promise.reject(Object.assign(new Error("made up"), { code })));
  expect(await failing("42P01")()).toEqual({ companies: [], latestClaims: [] });
  await expect(failing("ECONNREFUSED")()).rejects.toThrow("made up");
  const failingFor = (code: string) => createOrganisationOverview(() => Promise.reject(Object.assign(new Error("made up"), { code })));
  expect(await failingFor("42P01")(1)).toEqual({ companies: [], latestClaims: [] });
  await expect(failingFor("ECONNREFUSED")(1)).rejects.toThrow("made up");
});

test("limits both questions to one organisation, whose id travels as a value", async () => {
  const asked: { sql: string; values: unknown[] | undefined }[] = [];
  const load = createOrganisationOverview(async (sql, values) => {
    asked.push({ sql, values });
    return { rows: [] };
  });
  expect(await load(2)).toEqual({ companies: [], latestClaims: [] });
  expect(asked).toHaveLength(2);
  for (const { sql, values } of asked) {
    expect(sql).toContain("WHERE tenants.id = $1");
    expect(values).toEqual([2]);
  }
});

