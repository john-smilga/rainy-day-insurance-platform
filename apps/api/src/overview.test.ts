import { expect, test } from "vitest";
import { createOverview } from "./overview.js";

test("gives the rows of both questions", async () => {
  const load = createOverview(async (sql) => ({ rows: sql.includes("policyNumber") ? [{ policyNumber: "RD-1" }] : [{ name: "Puddle Mutual" }] }));
  expect(await load()).toEqual({ companies: [{ name: "Puddle Mutual" }], latestClaims: [{ policyNumber: "RD-1" }] });
});

test("is empty while there are no tables, and fails for any other reason", async () => {
  const failing = (code: string) => createOverview(() => Promise.reject(Object.assign(new Error("made up"), { code })));
  expect(await failing("42P01")()).toEqual({ companies: [], latestClaims: [] });
  await expect(failing("ECONNREFUSED")()).rejects.toThrow("made up");
});
