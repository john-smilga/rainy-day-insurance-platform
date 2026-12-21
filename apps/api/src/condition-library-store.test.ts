import { describe, expect, it } from "vitest";
import type { AuditActor } from "./audit.js";
import { createTemplateStore } from "./condition-library-store.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";

const REQUEST_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const JORDAN: AuditActor = { kind: "person", personId: 1 };
const KEEPERS = ["manager", "admin"] as const;

const ROW = { id: 7, title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10, active: true, version: 1 };
const NEW = { title: "Made-up survey report", reason: "A made-up survey of the damage.", blocking: true, dueInDays: 10 };

type Asked = { sql: string; values: unknown[] | undefined; inside: boolean };

/** A store whose questions answer `answer`, noting each with whether it ran inside the transaction, and how it ended. */
function storeOf(answer: (sql: string, call: number) => unknown[] | Error) {
  const asked: Asked[] = [];
  const ends: string[] = [];
  const settings: unknown[][] = [];
  const ask = (inside: boolean): Query => async (sql, values) => {
    asked.push({ sql, values, inside });
    const rows = answer(sql, asked.length);
    if (rows instanceof Error) throw rows;
    return { rows };
  };
  const transaction: Transaction = async (work) => {
    const inside = ask(true);
    const withSettings: Query = async (sql, values) => {
      if (sql.includes("set_config(")) {
        settings.push(values ?? []);
        return { rows: [] };
      }
      return inside(sql, values);
    };
    try {
      const result = await work(withSettings);
      ends.push("commit");
      return result;
    } catch (error) {
      ends.push("rollback");
      throw error;
    }
  };
  return { store: createTemplateStore(ask(false), transaction, () => REQUEST_ID), asked, ends, settings };
}

const databaseError = (code: string, constraint: string) => new Error("refused", { cause: Object.assign(new Error("refused"), { code, constraint }) });

describe("the reads", () => {
  it("list the library of one organisation, active entries first, then by title in any letter case, then by id", async () => {
    const { store, asked } = storeOf(() => [ROW, { ...ROW, id: 8, active: false }]);
    expect(await store.list(1)).toEqual([ROW, { ...ROW, id: 8, active: false }]);
    expect(asked[0]?.values).toEqual([1]);
    expect(asked[0]?.sql).toContain("WHERE condition_templates.tenant_id = $1");
    expect(asked[0]?.sql).toContain("ORDER BY condition_templates.active DESC, lower(condition_templates.title), condition_templates.id");
    expect(asked[0]?.inside).toBe(false);
  });

  it("find one entry only of that organisation", async () => {
    const { store, asked } = storeOf(() => []);
    expect(await store.find(1, 7)).toBeUndefined();
    expect(asked[0]?.values).toEqual([1, 7]);
    expect(asked[0]?.sql).toContain("condition_templates.tenant_id = $1 AND condition_templates.id = $2");
  });

  it("count the entries of the organisation", async () => {
    const { store, asked } = storeOf(() => [{ n: 42 }]);
    expect(await store.count(1)).toBe(42);
    expect(asked[0]?.values).toEqual([1]);
    expect(asked[0]?.sql).toContain("WHERE condition_templates.tenant_id = $1");
  });

  it("ask whether another entry of the organisation holds a title, in any letter case, leaving out the one edited", async () => {
    const { store, asked } = storeOf(() => [{ taken: true }]);
    expect(await store.titleTaken(1, "Police REPORT", 7)).toBe(true);
    expect(await store.titleTaken(1, "Police report", null)).toBe(true);
    expect(asked.map((item) => item.values)).toEqual([
      [1, "Police REPORT", 7],
      [1, "Police report", null],
    ]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("condition_templates.tenant_id = $1 AND lower(condition_templates.title) = lower($2::text)");
    expect(sql).toContain("($3::int IS NULL OR condition_templates.id <> $3::int)");
  });
});

describe("the writes", () => {
  it("add only after locking the organisation's library in a statement of its own, in the same transaction", async () => {
    const { store, asked } = storeOf((sql) => (sql.includes("pg_advisory_xact_lock") ? [] : /^\s*INSERT/.test(sql) ? [{ id: 7 }] : [ROW]));
    await store.add(2, NEW, "jordan@example.com", KEEPERS, JORDAN);
    expect(asked[0]).toEqual({ sql: "SELECT pg_advisory_xact_lock(hashtext('condition_templates'), $1::int)", values: [2], inside: true });
    expect(asked[1]?.sql).toMatch(/^\s*INSERT INTO condition_templates/);
    // A change needs no lock: it names one entry and its version.
    const changing = storeOf((sql) => (/^\s*UPDATE/.test(sql) ? [{ id: 7 }] : [ROW]));
    await changing.store.change(2, 7, { active: false }, 1, "jordan@example.com", KEEPERS, JORDAN);
    expect(changing.asked.some((item) => item.sql.includes("pg_advisory_xact_lock"))).toBe(false);
  });

  it("add inside the organisation, by a person with the roles, below the most and without the title, then read the answer", async () => {
    const { store, asked, ends, settings } = storeOf((sql) => (sql.includes("pg_advisory_xact_lock") ? [] : /^\s*INSERT/.test(sql) ? [{ id: 7 }] : [ROW]));
    expect(await store.add(1, NEW, " Jordan@Example.com ", KEEPERS, JORDAN)).toEqual(ROW);
    expect(asked.map((item) => item.inside)).toEqual([true, true, true]);
    asked.shift();
    expect(asked[0]?.values).toEqual([1, NEW.title, NEW.reason, true, 10, "jordan@example.com", KEEPERS]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("INSERT INTO condition_templates (tenant_id, title, reason, blocking, due_in_days)");
    expect(sql).not.toMatch(/INSERT INTO condition_templates \([^)]*(active|version|created_at)/);
    expect(sql).toContain("people.tenant_id = $1 AND people.email = $6 AND people.role = ANY($7::text[])");
    expect(sql).toContain("(SELECT count(*) FROM condition_templates AS existing WHERE existing.tenant_id = $1) < 100");
    expect(sql).toContain("NOT EXISTS (SELECT 1 FROM condition_templates AS same WHERE same.tenant_id = $1 AND lower(same.title) = lower($2::text))");
    expect(asked[1]?.values).toEqual([1, 7]);
    expect(ends).toEqual(["commit"]);
    expect(settings.flat()).toContain(REQUEST_ID);
  });

  it("change only what was sent, at the version seen, to a title no other entry holds, and only when something differs", async () => {
    const { store, asked } = storeOf(() => []);
    expect(await store.change(1, 7, { reason: "Made up", active: false }, 2, "jordan@example.com", KEEPERS, JORDAN)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.values).toEqual([1, 7, 2, false, null, true, "Made up", false, null, false, null, true, false, "jordan@example.com", KEEPERS]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("title = CASE WHEN $4::boolean THEN $5::text ELSE condition_templates.title END");
    expect(sql).toContain("active = CASE WHEN $12::boolean THEN $13::boolean ELSE condition_templates.active END");
    expect(sql).toContain("condition_templates.tenant_id = $1 AND condition_templates.id = $2 AND condition_templates.version = $3");
    expect(sql).toContain("changers.tenant_id = $1 AND changers.email = $14 AND changers.role = ANY($15::text[])");
    expect(sql).toContain("same.tenant_id = $1 AND same.id <> $2 AND lower(same.title) = lower(");
    expect(sql).toContain("IS DISTINCT FROM (condition_templates.title, condition_templates.reason, condition_templates.blocking, condition_templates.due_in_days, condition_templates.active)");
    expect(sql.slice(sql.indexOf("SET"), sql.indexOf("FROM"))).not.toMatch(/version|created_at|tenant_id/);
  });

  it("never write the history themselves", async () => {
    const { store, asked } = storeOf((sql) => (/^\s*(INSERT|UPDATE)/.test(sql) ? [{ id: 7 }] : [ROW]));
    await store.add(1, NEW, "jordan@example.com", KEEPERS, JORDAN);
    await store.change(1, 7, { title: "Made up" }, 1, "jordan@example.com", KEEPERS, JORDAN);
    await store.list(1);
    expect(asked.map((item) => item.sql).join("\n")).not.toContain("audit_log");
  });

  it("give a title the unique index refused as taken, nothing for another reason, and let every other error through", async () => {
    const twice = storeOf(() => databaseError("23505", "condition_templates_tenant_id_title"));
    expect(await twice.store.add(1, NEW, "jordan@example.com", KEEPERS, JORDAN)).toEqual({ kind: "title-taken" });
    expect(await twice.store.change(1, 7, { title: "Police report" }, 1, "jordan@example.com", KEEPERS, JORDAN)).toEqual({ kind: "title-taken" });
    expect(twice.ends).toEqual(["rollback", "rollback"]);
    const nothing = storeOf(() => []);
    expect(await nothing.store.add(1, NEW, "jordan@example.com", KEEPERS, JORDAN)).toBeUndefined();
    for (const other of [databaseError("23505", "condition_templates_pkey"), databaseError("23514", "condition_templates_title"), new Error("the connection broke")]) {
      await expect(storeOf(() => other).store.add(1, NEW, "jordan@example.com", KEEPERS, JORDAN)).rejects.toThrow();
    }
  });

  it("undo the write when the read of its answer fails", async () => {
    const { store, ends } = storeOf((_sql, call) => (call === 1 ? [{ id: 7 }] : new Error("the connection broke")));
    await expect(store.change(1, 7, { active: false }, 1, "jordan@example.com", KEEPERS, JORDAN)).rejects.toThrow("the connection broke");
    expect(ends).toEqual(["rollback"]);
  });
});
