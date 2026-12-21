import { describe, expect, it } from "vitest";
import type { Query } from "./fill-database.js";
import { createTaskStore, TASKS } from "./task-store.js";

const COUNTS = { count_all: 2, count_overdue: 1, count_condition: 1, count_deadline: 1, count_unassigned: 0, count_review: 0 };
const EMPTY_TASK = {
  kind: null,
  dueOn: null,
  overdue: false,
  claimId: null,
  policyNumber: null,
  holderName: null,
  stage: null,
  claimStatus: null,
  ownerId: null,
  owner: null,
  conditionId: null,
  conditionTitle: null,
  conditionStatus: null,
  conditionVersion: null,
  conditionBlocking: null,
};
const CLAIM_PART = { claimId: 4, policyNumber: "RD-00000004", holderName: "Edda Thunderby", stage: "in_review", claimStatus: "in review", ownerId: 3, owner: "Avery Made-up" };
const CONDITION_ROW = {
  ...COUNTS,
  ...EMPTY_TASK,
  ...CLAIM_PART,
  kind: "condition",
  dueOn: null,
  conditionId: 9,
  conditionTitle: "Police report",
  conditionStatus: "open",
  conditionVersion: 2,
  conditionBlocking: true,
};
const DEADLINE_ROW = { ...COUNTS, ...EMPTY_TASK, ...CLAIM_PART, kind: "deadline", dueOn: "2026-12-01", overdue: true };

function storeOf(rows: unknown[]) {
  const asked: { sql: string; values: unknown[] | undefined }[] = [];
  const query: Query = async (sql, values) => {
    asked.push({ sql, values });
    return { rows };
  };
  return { store: createTaskStore(query), asked };
}

/** The statement's part between two markers. */
const partOf = (start: string, end: string) => TASKS.slice(TASKS.indexOf(start), TASKS.indexOf(end, TASKS.indexOf(start) + start.length));

const CONDITION_PART = partOf("SELECT 'condition'", "UNION ALL");
const DEADLINE_PART = partOf("SELECT 'deadline'", "UNION ALL");
const UNASSIGNED_PART = partOf("SELECT 'unassigned'", "UNION ALL");
const REVIEW_PART = partOf("SELECT 'review'", "counted AS");

describe("the statement", () => {
  it("names the organisation on the claims of every part, and on the conditions too", () => {
    for (const part of [CONDITION_PART, DEADLINE_PART, UNASSIGNED_PART, REVIEW_PART]) expect(part).toContain("claims.tenant_id = $1");
    expect(CONDITION_PART).toContain("claim_conditions.tenant_id = $1");
  });

  it("names the organisation in every join", () => {
    const joins = TASKS.split("\n").filter((line) => /\bJOIN\b/.test(line) && !line.includes("LEFT JOIN (") && line.trim() !== ") ON true");
    expect(joins.length).toBeGreaterThanOrEqual(6);
    for (const join of joins) expect(join).toMatch(/tenant_id = (\$1|claims\.tenant_id|claim_conditions\.tenant_id)/);
  });

  it("guards every part by whether the person gets that kind", () => {
    expect(CONDITION_PART).toContain("WHERE $3::boolean");
    expect(DEADLINE_PART).toContain("WHERE $4::boolean");
    expect(UNASSIGNED_PART).toContain("WHERE $5::boolean");
    expect(REVIEW_PART).toContain("WHERE $6::boolean");
  });

  it("asks for the person's open conditions on undecided claims", () => {
    expect(CONDITION_PART).toContain("claim_conditions.owner_id = $2::int AND claim_conditions.status = 'open' AND claims.status IN ('open', 'in review')");
  });

  it("compares the decide-by date with the day passed, never the database's", () => {
    expect(DEADLINE_PART).toContain("claims.owner_id = $2::int AND claims.status IN ('open', 'in review') AND claims.decide_by < $7::date");
    expect(TASKS).not.toMatch(/current_date|now\(\)/i);
  });

  it("asks for undecided claims nobody owns", () => {
    expect(UNASSIGNED_PART).toContain("claims.owner_id IS NULL AND claims.status IN ('open', 'in review')");
  });

  it("leaves out the person's own filings from the review, and claims not in review", () => {
    expect(REVIEW_PART).toContain("claims.stage = 'in_review' AND claims.status IN ('open', 'in review')");
    expect(REVIEW_PART).toContain("claims.filed_by IS DISTINCT FROM $2::int");
  });

  it("gives a reviewer the claims of nobody, of the person, and of owners who are no reviewers or filed them, without the person's overdue ones", () => {
    expect(REVIEW_PART).toContain("$14::boolean");
    // Judged by the reviewer roles, not by every role that may decide: a claim of an owner who became a manager still
    // reaches an adjuster.
    expect(REVIEW_PART).toContain(
      "(claims.owner_id IS NULL OR claims.owner_id = $2::int OR claim_owners.role <> ALL($15::text[]) OR claims.owner_id = claims.filed_by)",
    );
    expect(REVIEW_PART).toContain("NOT (claims.owner_id IS NOT DISTINCT FROM $2::int AND claims.decide_by IS NOT NULL AND claims.decide_by < $7::date)");
  });

  it("gives anyone else who decides only the claims no reviewer other than the filer can decide", () => {
    expect(REVIEW_PART).toContain("NOT $14::boolean");
    expect(REVIEW_PART).toContain("reviewers.tenant_id = $1 AND reviewers.role = ANY($15::text[]) AND reviewers.id IS DISTINCT FROM claims.filed_by");
  });

  it("casts every count to a whole number, and a missing due date to not overdue", () => {
    expect(TASKS.match(/count\(\*\)[^,\n]*::int AS count_/g)).toHaveLength(6);
    expect(TASKS).toContain("coalesce(page.due_on < $7::date, false) AS overdue");
  });

  it("sorts and pages by the same four columns, a missing due date last", () => {
    const order = "coalesce(due_on, DATE '9999-12-31'), rank, claim_id, condition_id";
    expect(TASKS).toContain(`(${order}) > ($9::date, $10::int, $11::int, $12::int)`);
    expect(TASKS).toContain(`ORDER BY ${order}`);
    expect(TASKS).toContain("ORDER BY coalesce(page.due_on, DATE '9999-12-31'), page.rank, page.claim_id, page.condition_id");
  });

  it("gives the counts and the page in one statement, with one row even for an empty page", () => {
    expect(TASKS).toContain("FROM counted\n  LEFT JOIN (");
    expect(TASKS).toContain(") ON true");
  });
});

describe("the list", () => {
  it("sends the values in their places", async () => {
    const { store, asked } = storeOf([{ ...COUNTS, ...EMPTY_TASK }]);
    const after = { due: "2026-12-01", rank: 1, claimId: 7, conditionId: 0, show: "overdue" as const };
    await store.list(1, 4, ["condition", "deadline", "review"], true, ["adjuster"], "overdue", after, 6, "2026-12-21");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.sql).toBe(TASKS);
    expect(asked[0]?.values).toEqual([1, 4, true, true, false, true, "2026-12-21", "overdue", "2026-12-01", 1, 7, 0, 6, true, ["adjuster"]]);
  });

  it("sends no cursor as empty values", async () => {
    const { store, asked } = storeOf([{ ...COUNTS, ...EMPTY_TASK }]);
    await store.list(1, 1, ["unassigned"], false, ["adjuster"], null, undefined, 21, "2026-12-21");
    expect(asked[0]?.values?.slice(7, 12)).toEqual([null, null, null, null, null]);
  });

  it("reads the counts, and no task from the one row of an empty page", async () => {
    const { store } = storeOf([{ ...COUNTS, ...EMPTY_TASK }]);
    expect(await store.list(1, 3, ["condition"], false, [], null, undefined, 21, "2026-12-21")).toEqual({
      counts: { all: 2, overdue: 1, condition: 1, deadline: 1, unassigned: 0, review: 0 },
      tasks: [],
    });
  });

  it("reads the tasks, with the condition only on a condition task", async () => {
    const { store } = storeOf([CONDITION_ROW, DEADLINE_ROW]);
    const { tasks } = await store.list(1, 3, ["condition", "deadline"], false, [], null, undefined, 21, "2026-12-21");
    expect(tasks).toEqual([
      { kind: "condition", dueOn: null, overdue: false, ...CLAIM_PART, condition: { id: 9, title: "Police report", status: "open", version: 2, blocking: true } },
      { kind: "deadline", dueOn: "2026-12-01", overdue: true, ...CLAIM_PART, condition: null },
    ]);
  });

  it.each([
    ["a count as text", { ...CONDITION_ROW, count_all: "2" }],
    ["an unknown kind", { ...CONDITION_ROW, kind: "chore" }],
    ["an empty overdue", { ...CONDITION_ROW, overdue: null }],
    ["a condition task without its condition", { ...CONDITION_ROW, conditionTitle: null }],
    ["a task without its claim", { ...DEADLINE_ROW, policyNumber: null }],
  ])("fails on a row with %s", async (_name, row) => {
    const { store } = storeOf([row]);
    await expect(store.list(1, 3, ["condition", "deadline"], false, [], null, undefined, 21, "2026-12-21")).rejects.toThrow();
  });

  it("fails without the row of the counts", async () => {
    const { store } = storeOf([]);
    await expect(store.list(1, 3, ["condition"], false, [], null, undefined, 21, "2026-12-21")).rejects.toThrow();
  });
});
