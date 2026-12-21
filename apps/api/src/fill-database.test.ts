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
  expect(await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 })).toEqual({ tenants: 2, people: 8, policies: 60, claims: 20, assignments: 18 });
  expect(done[0]).toBe("BEGIN");
  expect(done.slice(1, 7)).toEqual([
    "DELETE FROM documents",
    "DELETE FROM claim_assignments",
    "DELETE FROM claims",
    "DELETE FROM policies",
    "DELETE FROM people",
    "DELETE FROM tenants",
  ]);
  expect(done.slice(-3)).toEqual(["SELECT setval('claims_id_seq', coalesce(max(id),", "SELECT setval('claim_assignments_id_seq', coalesce(max(id),", "COMMIT"]);
  const inserts = done.filter((sql) => sql.startsWith("INSERT"));
  expect(new Set(inserts)).toEqual(new Set(["INSERT INTO tenants", "INSERT INTO people", "INSERT INTO policies", "INSERT INTO claims", "INSERT INTO claim_assignments"]));
  expect(inserts.lastIndexOf("INSERT INTO claim_assignments")).toBeGreaterThan(inserts.indexOf("INSERT INTO claims"));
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
  // Only people who may file: the admins, Quinn (5) and Drew (8), never do.
  const people = [
    [1, 3, 4],
    [2, 6, 7],
  ];
  claimInserts.forEach(({ sql, rows }, index) => {
    expect(sql).toMatch(/INSERT INTO claims \([^)]*filed_by[^)]*\)/);
    expect(sql).toContain("filed_by integer");
    expect(Array.isArray(rows)).toBe(true);
    for (const row of rows as { filed_by: unknown }[]) expect(people[index]).toContain(row.filed_by);
  });
});

test("seeded people carry their roles", async () => {
  const peopleInserts: { sql: string; rows: unknown }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO people")) peopleInserts.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 3 });
  expect(peopleInserts).toHaveLength(1);
  expect(peopleInserts[0]?.sql).toMatch(/INSERT INTO people \([^)]*role[^)]*\)/);
  expect(peopleInserts[0]?.sql).toContain("role text");
  expect((peopleInserts[0]?.rows as { role: unknown }[]).map(({ role }) => role)).toEqual(["manager", "manager", "handler", "adjuster", "admin", "handler", "adjuster", "admin"]);
});

test("seeded claims name their owner, and each owned claim has its change of owner", async () => {
  const claims: { owner_id: unknown; id: unknown }[] = [];
  const changes: { sql: string; rows: { claim_id: unknown; owner_id: unknown; assigned_by: unknown; assigned_at: unknown }[] }[] = [];
  const query: Query = async (sql, values) => {
    if (sql.startsWith("INSERT INTO claims")) {
      expect(sql).toMatch(/INSERT INTO claims \([^)]*owner_id[^)]*\)/);
      claims.push(...JSON.parse(String(values?.[0])));
    }
    if (sql.startsWith("INSERT INTO claim_assignments")) changes.push({ sql, rows: JSON.parse(String(values?.[0])) });
    return { rows: [] };
  };
  await fillDatabase(query, { tenants: 2, policiesPerTenant: 30 });
  expect(changes).toHaveLength(2);
  expect(changes[0]?.sql).toContain("assigned_at timestamptz");
  expect(changes[0]?.sql).not.toContain("previous_owner_id");
  const rows = changes.flatMap(({ rows }) => rows);
  const ownedClaims = claims.filter(({ owner_id }) => owner_id !== null);
  expect(rows.map(({ claim_id, owner_id }) => [claim_id, owner_id])).toEqual(ownedClaims.map(({ id, owner_id }) => [id, owner_id]));
  // Avery (3) and Morgan (4) own claims in the first company, Taylor (6) and Casey (7) in the second; their managers assign.
  expect(new Set(ownedClaims.map(({ owner_id }) => owner_id))).toEqual(new Set([3, 4, 6, 7]));
  expect(new Set(rows.map(({ assigned_by }) => assigned_by))).toEqual(new Set([1, 2]));
});
