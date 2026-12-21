import { expect, test } from "vitest";
import { fillDatabase, readSize, type Query } from "./fill-database.js";

function fakeDatabase(failAt?: string) {
  const done: string[] = [];
  const query: Query = async (sql) => {
    done.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
    if (failAt && sql.startsWith(failAt)) throw new Error("made up");
    return { rows: [] };
  };
  return { done, query };
}

test("fills the tables in one go and counts the rows", async () => {
  const { done, query } = fakeDatabase();
  expect(await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 })).toEqual({ tenants: 2, people: 8, policies: 60, claims: 20 });
  expect(done[0]).toBe("BEGIN");
  expect(done.slice(1, 6)).toEqual(["DELETE FROM documents", "DELETE FROM claims", "DELETE FROM policies", "DELETE FROM people", "DELETE FROM tenants"]);
  expect(done.slice(-2)).toEqual(["SELECT setval('claims_id_seq', coalesce(max(id),", "COMMIT"]);
  const inserts = done.filter((sql) => sql.startsWith("INSERT"));
  expect(new Set(inserts)).toEqual(new Set(["INSERT INTO tenants", "INSERT INTO people", "INSERT INTO policies", "INSERT INTO claims"]));
  expect(inserts.indexOf("INSERT INTO people")).toBe(inserts.indexOf("INSERT INTO tenants") + 1);
});

test("a failure leaves the tables as they were", async () => {
  const { done, query } = fakeDatabase("INSERT INTO policies");
  await expect(fillDatabase(query, { tenants: 1, policiesPerTenant: 1 })).rejects.toThrow("made up");
  expect(done.at(-1)).toBe("ROLLBACK");
  expect(done).not.toContain("COMMIT");
});

test("the size is small unless a number says otherwise", () => {
  expect(readSize({})).toEqual({ tenants: 5, policiesPerTenant: 100 });
  expect(readSize({ POLICIES_PER_TENANT: "20000" }).policiesPerTenant).toBe(20_000);
  for (const value of ["", "0", "-1", "1e3", "1000000"]) expect(() => readSize({ POLICIES_PER_TENANT: value })).toThrow("POLICIES_PER_TENANT");
});

test("seeded claims that are decided name nobody who decided, and carry no note", async () => {
  const claimInserts: string[] = [];
  const query: Query = async (sql) => {
    if (sql.startsWith("INSERT INTO claims")) claimInserts.push(sql);
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 1, policiesPerTenant: 30 });
  expect(claimInserts.length).toBeGreaterThan(0);
  for (const sql of claimInserts) expect(sql).not.toMatch(/decided_by|decision_note/);
});

test("seeded claims name the person who filed them", async () => {
  const claimInserts: { sql: string; rows: unknown }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO claims")) claimInserts.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 });
  expect(claimInserts).toHaveLength(2);
  const people = [
    [1, 3, 4, 5],
    [2, 6, 7, 8],
  ];
  claimInserts.forEach(({ sql, rows }, index) => {
    expect(sql).toMatch(/INSERT INTO claims \([^)]*filed_by[^)]*\)/);
    expect(sql).toContain("filed_by integer");
    expect(Array.isArray(rows)).toBe(true);
    for (const row of rows as { filed_by: unknown }[]) expect(people[index]).toContain(row.filed_by);
  });
});
