import { describe, expect, it, vi } from "vitest";
import type { FindOrganisation, Membership } from "./organisations.js";
import {
  answerTasks,
  decodeTaskCursor,
  encodeTaskCursor,
  isReviewer,
  kindsFor,
  NO_COUNTS,
  readTaskQuery,
  REVIEWER_ROLES,
  type Task,
  type TaskCounts,
  type TaskStore,
} from "./tasks.js";

const UMBRELLA = { id: 1, name: "Umbrella & Sons" };

/** One made-up person of each role in organisation 1. */
const MEMBERS: Record<string, Membership> = {
  "avery@example.com": { ...UMBRELLA, role: "handler", personId: 3 },
  "morgan@example.com": { ...UMBRELLA, role: "adjuster", personId: 4 },
  "jordan@example.com": { ...UMBRELLA, role: "manager", personId: 1 },
  "quinn@example.com": { ...UMBRELLA, role: "admin", personId: 5 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];

const NOW = () => new Date("2026-12-21T23:30:00Z");

const CONDITION_TASK: Task = {
  kind: "condition",
  dueOn: "2026-12-20",
  overdue: true,
  claimId: 4,
  policyNumber: "RD-00000004",
  holderName: "Edda Thunderby",
  stage: "gathering_evidence",
  claimStatus: "open",
  ownerId: 3,
  owner: "Avery Made-up",
  condition: { id: 9, title: "Police report", status: "open", version: 2, blocking: true },
};
const DEADLINE_TASK: Task = { ...CONDITION_TASK, kind: "deadline", dueOn: "2026-12-21", overdue: false, claimId: 7, condition: null };
const UNDATED_TASK: Task = { ...CONDITION_TASK, dueOn: null, overdue: false, condition: { id: 12, title: "Repair estimate", status: "open", version: 1, blocking: false } };

const COUNTS: TaskCounts = { all: 3, overdue: 1, condition: 2, deadline: 1, unassigned: 0, review: 0 };

function storeOf(tasks: Task[]): TaskStore & { list: ReturnType<typeof vi.fn> } {
  return { list: vi.fn(async () => ({ counts: COUNTS, tasks })) };
}

describe("the kinds of each role", () => {
  it.each([
    ["handler", ["condition", "deadline"]],
    ["adjuster", ["condition", "deadline", "review"]],
    ["manager", ["condition", "unassigned", "review"]],
    ["admin", []],
  ] as const)("gives a %s %j", (role, kinds) => {
    expect(kindsFor(role)).toEqual(kinds);
  });

  it("counts only the adjuster as a reviewer", () => {
    expect([isReviewer("handler"), isReviewer("adjuster"), isReviewer("manager"), isReviewer("admin")]).toEqual([false, true, false, false]);
    expect(REVIEWER_ROLES).toEqual(["adjuster"]);
  });
});

describe("the query of the list", () => {
  it.each(["overdue", "condition", "deadline", "unassigned", "review"])("takes the filter %s", (show) => {
    expect(readTaskQuery({ show })).toEqual({ ok: true, request: { show, after: undefined, limit: 20 } });
  });

  it("takes no filter, and drops keys it does not know", () => {
    expect(readTaskQuery({ colour: "made-up" })).toEqual({ ok: true, request: { show: null, after: undefined, limit: 20 } });
  });

  it("refuses an unknown filter, naming it", () => {
    expect(readTaskQuery({ show: "everything" })).toEqual({
      ok: false,
      answer: { status: 400, body: { error: { code: "bad_request", field: "show", message: "Choose one of: overdue, condition, deadline, unassigned, review." } } },
    });
  });

  it.each(["0", "51", "1.5", "five"])("refuses the limit %s", (limit) => {
    const read = readTaskQuery({ limit });
    expect(read.ok ? undefined : read.answer.body.error.field).toBe("limit");
  });

  it("takes a limit of 1 to 50", () => {
    expect(readTaskQuery({ limit: "50" })).toMatchObject({ ok: true, request: { limit: 50 } });
  });

  it("refuses a cursor of another filter, and one it did not make", () => {
    const overdue = encodeTaskCursor({ due: "2026-12-01", rank: 0, claimId: 4, conditionId: 9, show: "overdue" });
    for (const query of [{ show: "review", cursor: overdue }, { cursor: overdue }, { cursor: "made-up" }, { cursor: Buffer.from('{"d":"2026-12-01"}').toString("base64url") }]) {
      const read = readTaskQuery(query);
      expect(read.ok ? undefined : read.answer.body.error.field).toBe("cursor");
    }
  });

  it("refuses a cursor with a day PostgreSQL cannot read, such as year 0, with 400 before any query", async () => {
    const cursor = Buffer.from(JSON.stringify({ d: "0000-01-01", k: 0, c: 1, n: 0, s: null })).toString("base64url");
    const read = readTaskQuery({ cursor });
    expect(read.ok ? undefined : [read.answer.status, read.answer.body.error.field]).toEqual([400, "cursor"]);
    const tasks = storeOf([]);
    expect((await answerTasks("avery@example.com", "1", { cursor }, { find, tasks }, NOW)).status).toBe(400);
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("takes a cursor of the first day of year 1", () => {
    const cursor = encodeTaskCursor({ due: "0001-01-01", rank: 0, claimId: 1, conditionId: 0, show: null });
    expect(readTaskQuery({ cursor }).ok).toBe(true);
  });

  it("takes a cursor of the same filter", () => {
    const cursor = encodeTaskCursor({ due: "2026-12-01", rank: 3, claimId: 4, conditionId: 0, show: "review" });
    expect(readTaskQuery({ show: "review", cursor })).toEqual({
      ok: true,
      request: { show: "review", after: { due: "2026-12-01", rank: 3, claimId: 4, conditionId: 0, show: "review" }, limit: 20 },
    });
  });
});

describe("the cursor", () => {
  it("comes back as it went", () => {
    const cursor = { due: "9999-12-31", rank: 0, claimId: 2_147_483_647, conditionId: 12, show: null };
    expect(decodeTaskCursor(encodeTaskCursor(cursor))).toEqual(cursor);
  });

  it.each([
    { d: "2026-13-01", k: 0, c: 1, n: 0, s: null },
    { d: "2026-02-30", k: 0, c: 1, n: 0, s: null },
    { d: "0000-01-01", k: 0, c: 1, n: 0, s: null },
    { d: "0000-12-31", k: 0, c: 1, n: 0, s: null },
    { d: "2026-12-01", k: 4, c: 1, n: 0, s: null },
    { d: "2026-12-01", k: 0, c: 0, n: 0, s: null },
    { d: "2026-12-01", k: 0, c: 1, n: -1, s: null },
    { d: "2026-12-01", k: 0, c: 1, n: 0, s: "everything" },
  ])("is refused when it holds %j", (value) => {
    expect(decodeTaskCursor(Buffer.from(JSON.stringify(value)).toString("base64url"))).toBeUndefined();
  });
});

describe("the answer", () => {
  it("answers 404 for another organisation, without asking the store", async () => {
    const tasks = storeOf([CONDITION_TASK]);
    const answer = await answerTasks("avery@example.com", "2", {}, { find, tasks }, NOW);
    expect(answer.status).toBe(404);
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("answers 403 to a person without an organisation, without asking the store", async () => {
    const tasks = storeOf([CONDITION_TASK]);
    const answer = await answerTasks("nobody@example.com", "1", {}, { find, tasks }, NOW);
    expect([answer.status, answer.body]).toEqual([403, { error: { code: "no_organisation", message: "Your account has no organisation." } }]);
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("gives an admin an empty page with zero counts, without asking the store", async () => {
    const tasks = storeOf([CONDITION_TASK]);
    const answer = await answerTasks("quinn@example.com", "1", { show: "overdue" }, { find, tasks }, NOW);
    expect(answer).toEqual({ status: 200, body: { data: [], counts: NO_COUNTS, kinds: [], show: "overdue", nextCursor: null, today: "2026-12-21" } });
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("refuses a wrong query before asking the store", async () => {
    const tasks = storeOf([CONDITION_TASK]);
    const answer = await answerTasks("avery@example.com", "1", { show: "everything" }, { find, tasks }, NOW);
    expect(answer.status).toBe(400);
    expect(tasks.list).not.toHaveBeenCalled();
  });

  it("asks for the checked organisation and person, the kinds, the review rule and today in UTC, one more than the limit", async () => {
    const tasks = storeOf([]);
    await answerTasks("morgan@example.com", "1", { limit: "5", show: "review" }, { find, tasks }, NOW);
    expect(tasks.list).toHaveBeenCalledWith(1, 4, ["condition", "deadline", "review"], true, REVIEWER_ROLES, "review", undefined, 6, "2026-12-21");
    await answerTasks("jordan@example.com", "1", {}, { find, tasks }, NOW);
    expect(tasks.list).toHaveBeenLastCalledWith(1, 1, ["condition", "unassigned", "review"], false, ["adjuster"], null, undefined, 21, "2026-12-21");
  });

  it("passes the cursor on", async () => {
    const tasks = storeOf([]);
    const cursor = encodeTaskCursor({ due: "2026-12-01", rank: 1, claimId: 7, conditionId: 0, show: null });
    await answerTasks("avery@example.com", "1", { cursor }, { find, tasks }, NOW);
    expect(tasks.list.mock.calls[0]?.[6]).toEqual({ due: "2026-12-01", rank: 1, claimId: 7, conditionId: 0, show: null });
  });

  it("gives the page with its counts and kinds, and no next page when no more came back", async () => {
    const tasks = storeOf([CONDITION_TASK, DEADLINE_TASK]);
    const answer = await answerTasks("avery@example.com", "1", { limit: "2" }, { find, tasks }, NOW);
    expect(answer).toEqual({
      status: 200,
      body: { data: [CONDITION_TASK, DEADLINE_TASK], counts: COUNTS, kinds: ["condition", "deadline"], show: null, nextCursor: null, today: "2026-12-21" },
    });
  });

  it("makes the next page's cursor from the last task shown when one more came back", async () => {
    const tasks = storeOf([CONDITION_TASK, DEADLINE_TASK, UNDATED_TASK]);
    const answer = await answerTasks("avery@example.com", "1", { limit: "2", show: "overdue" }, { find, tasks }, NOW);
    const body = "data" in answer.body ? answer.body : undefined;
    expect(body?.data).toEqual([CONDITION_TASK, DEADLINE_TASK]);
    expect(decodeTaskCursor(body?.nextCursor ?? "")).toEqual({ due: "2026-12-21", rank: 1, claimId: 7, conditionId: 0, show: "overdue" });
  });

  it("names a task without a due date by the day that stands for none, and its condition", async () => {
    const tasks = storeOf([UNDATED_TASK, UNDATED_TASK]);
    const answer = await answerTasks("avery@example.com", "1", { limit: "1" }, { find, tasks }, NOW);
    const body = "data" in answer.body ? answer.body : undefined;
    expect(decodeTaskCursor(body?.nextCursor ?? "")).toEqual({ due: "9999-12-31", rank: 0, claimId: 4, conditionId: 12, show: null });
  });
});
