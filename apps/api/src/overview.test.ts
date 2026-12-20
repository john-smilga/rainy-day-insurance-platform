import { expect, test } from "vitest";
import { createOrganisationOverview, createOverview } from "./overview.js";

test("gives the rows of both questions", async () => {
  const load = createOverview(async (sql) => ({ rows: sql.includes("policyNumber") ? [{ policyNumber: "RD-1" }] : [{ name: "Puddle Mutual" }] }));
  expect(await load()).toEqual({ companies: [{ name: "Puddle Mutual" }], latestClaims: [{ policyNumber: "RD-1" }] });
});

test("is empty while there are no tables, and fails for any other reason", async () => {
  const failing = (code: string) => createOverview(() => Promise.reject(Object.assign(new Error("made up"), { code })));
  expect(await failing("42P01")()).toEqual({ companies: [], latestClaims: [] });
  await expect(failing("ECONNREFUSED")()).rejects.toThrow("made up");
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

test("asks for every company without a filter", async () => {
  const asked: string[] = [];
  await createOverview(async (sql) => {
    asked.push(sql);
    return { rows: [] };
  })();
  expect(asked.join()).not.toContain("WHERE");
});
