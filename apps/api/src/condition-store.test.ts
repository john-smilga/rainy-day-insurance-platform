import { describe, expect, it } from "vitest";
import type { AuditActor } from "./audit.js";
import { createConditionStore } from "./condition-store.js";
import { moveFor } from "./conditions.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";

const REQUEST_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const AVERY: AuditActor = { kind: "person", personId: 3 };
const ROLES_THAT_MANAGE = ["handler", "adjuster", "manager"] as const;

const ROW = {
  id: 9,
  claimId: 4,
  title: "Police report",
  reason: "A theft is paid only with the report of the police.",
  blocking: true,
  status: "open",
  statusNote: null,
  ownerId: 4,
  owner: "Morgan Example",
  dueOn: "2026-12-28",
  createdBy: "Avery Example",
  createdOn: "2026-12-20",
  version: 1,
  templateId: null,
};

type Asked = { sql: string; values: unknown[] | undefined; inside: boolean };

/**
 * A store whose questions answer `answer`, noting each with whether it ran inside the transaction, and whether the
 * transaction was kept or undone.
 */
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
  return { store: createConditionStore(ask(false), transaction, () => REQUEST_ID), asked, ends, settings };
}

const refusal = (constraint: string) => new Error("refused", { cause: Object.assign(new Error("refused"), { code: "23514", constraint }) });

describe("the reads", () => {
  it("list the conditions of one claim of the organisation, in id order, with the people found inside it", async () => {
    const { store, asked } = storeOf(() => [ROW, { ...ROW, id: 10, status: "on_hold" }]);
    expect(await store.list(1, 4)).toEqual([ROW, { ...ROW, id: 10, status: "on_hold" }]);
    const sql = asked[0]?.sql ?? "";
    expect(asked[0]?.values).toEqual([1, 4]);
    expect(sql).toContain("WHERE claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2");
    expect(sql).toContain("ORDER BY claim_conditions.id");
    expect(sql).toContain("owners.tenant_id = claim_conditions.tenant_id AND owners.id = claim_conditions.owner_id");
    expect(sql).toContain("creators.tenant_id = claim_conditions.tenant_id AND creators.id = claim_conditions.created_by");
    expect(sql).toContain('claim_conditions.template_id AS "templateId"');
    expect(asked[0]?.inside).toBe(false);
  });

  it("find one condition only on that claim of that organisation", async () => {
    const { store, asked } = storeOf(() => []);
    expect(await store.find(1, 4, 9)).toBeUndefined();
    expect(asked[0]?.values).toEqual([1, 4, 9]);
    expect(asked[0]?.sql).toContain("claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = $2 AND claim_conditions.id = $3");
  });

  it("give the possible owners of the organisation with these roles", async () => {
    const { store, asked } = storeOf(() => [{ id: 3, name: "Avery Example", role: "handler" }]);
    expect(await store.owners(1, ROLES_THAT_MANAGE)).toEqual([{ id: 3, name: "Avery Example", role: "handler" }]);
    expect(asked[0]?.values).toEqual([1, ROLES_THAT_MANAGE]);
    expect(asked[0]?.sql).toContain("WHERE tenant_id = $1 AND role = ANY($2::text[])");
  });
});

describe("the writes", () => {
  it("add after locking the claim in a statement of its own, then read the answer, all on the same connection", async () => {
    const { store, asked, ends, settings } = storeOf((_sql, call) => (call === 1 ? [{ id: 4 }] : call === 2 ? [{ id: 9 }] : [ROW]));
    const condition = { title: "Police report", reason: "Needed.", blocking: true, ownerId: 4, dueOn: "2026-12-28", templateId: 3 };
    expect(await store.add(1, 4, condition, " Avery@Example.com ", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, AVERY)).toEqual(ROW);
    expect(asked.map((item) => item.inside)).toEqual([true, true, true]);
    const lock = asked[0]?.sql ?? "";
    expect(asked[0]?.values).toEqual([1, 4]);
    expect(lock).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
    expect(lock).toMatch(/FOR UPDATE\s*$/);
    expect(lock).not.toContain("INSERT");
    expect(asked[1]?.values).toEqual([1, 4, "Police report", "Needed.", true, 4, "2026-12-28", "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, 3]);
    const sql = asked[1]?.sql ?? "";
    expect(sql).toContain("INSERT INTO claim_conditions (tenant_id, claim_id, title, reason, blocking, owner_id, due_on, created_by, template_id)");
    expect(sql).not.toMatch(/INSERT INTO claim_conditions \([^)]*(status|version|created_at)/);
    expect(sql).toContain("claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')");
    expect(sql).toContain("adders.tenant_id = claims.tenant_id AND adders.email = $8 AND adders.role = ANY($9::text[])");
    expect(sql).toContain("existing.tenant_id = $1 AND existing.claim_id = $2) < 50");
    expect(sql).toContain("owners.tenant_id = $1 AND owners.id = $6::int AND owners.role = ANY($10::text[])");
    // The library entry only of the organisation, and only while it is active.
    expect(sql).toContain("($11::int IS NULL OR EXISTS (SELECT 1 FROM condition_templates AS templates WHERE templates.tenant_id = $1 AND templates.id = $11::int AND templates.active))");
    expect(asked[2]?.values).toEqual([1, 4, 9]);
    expect(ends).toEqual(["commit"]);
    expect(settings.flat()).toContain(REQUEST_ID);
  });

  it("change only what was sent, at the version seen, and only when something differs", async () => {
    const { store, asked } = storeOf(() => []);
    expect(await store.change(1, 4, 9, { dueOn: null }, 2, "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, AVERY)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.sql).not.toContain("FOR UPDATE");
    expect(asked[0]?.values).toEqual([1, 4, 9, 2, false, null, true, null, "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("SET owner_id = CASE WHEN $5::boolean THEN $6::int ELSE claim_conditions.owner_id END, due_on = CASE WHEN $7::boolean THEN $8::date ELSE claim_conditions.due_on END");
    expect(sql).toContain("claim_conditions.version = $4");
    expect(sql).toContain("IS DISTINCT FROM (claim_conditions.owner_id, claim_conditions.due_on)");
    expect(sql).toContain("changers.tenant_id = $1 AND changers.email = $9 AND changers.role = ANY($10::text[])");
    expect(sql.slice(sql.indexOf("SET"), sql.indexOf("FROM"))).not.toMatch(/status|version/);
  });

  it("move at the status and version seen, with the note, by a person with the roles of the move", async () => {
    const { store, asked } = storeOf((_sql, call) => (call === 1 ? [{ id: 9 }] : [{ ...ROW, status: "waived", statusNote: "Made up", version: 2 }]));
    const move = moveFor("open", "waived");
    if (move === undefined) throw new Error("no such move");
    expect(await store.move(1, 4, 9, move, 1, "Made up", "jordan@example.com", ["manager"], AVERY)).toMatchObject({ status: "waived", version: 2 });
    expect(asked[0]?.values).toEqual([1, 4, 9, 1, "waived", "Made up", "open", "jordan@example.com", ["manager"]]);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("SET status = $5::text, status_note = $6::text");
    expect(sql).toContain("claim_conditions.status = $7::text");
    expect(sql).toContain("movers.tenant_id = $1 AND movers.email = $8 AND movers.role = ANY($9::text[])");
    expect(asked[1]?.inside).toBe(true);
  });

  it("give nothing when the database refuses a write because the claim was decided meanwhile, and let every other error through", async () => {
    const decided = storeOf(() => refusal("claim_conditions_claim_undecided"));
    const condition = { title: "Police report", reason: "Needed.", blocking: true, ownerId: null, dueOn: null, templateId: null };
    expect(await decided.store.add(1, 4, condition, "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, AVERY)).toBeUndefined();
    expect(decided.ends).toEqual(["rollback"]);
    const other = storeOf(() => refusal("claim_conditions_move"));
    await expect(other.store.add(1, 4, condition, "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, AVERY)).rejects.toThrow("refused");
  });

  it("undo the write when the read of its answer fails", async () => {
    const { store, ends } = storeOf((_sql, call) => (call === 1 ? [{ id: 9 }] : new Error("the connection broke")));
    await expect(store.change(1, 4, 9, { ownerId: 3 }, 1, "avery@example.com", ROLES_THAT_MANAGE, ROLES_THAT_MANAGE, AVERY)).rejects.toThrow("the connection broke");
    expect(ends).toEqual(["rollback"]);
  });
});
