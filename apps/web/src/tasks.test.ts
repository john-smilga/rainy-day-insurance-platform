import { afterEach, describe, expect, it, vi } from "vitest";
import type { Claim, Outcome } from "./claims";
import { type Condition, CONDITION_CHANGED } from "./conditions";
import { OWNER_CHANGED } from "./owners";
import {
  ACTION_NOT_AVAILABLE,
  ACTION_UNCONFIRMED,
  type ActionOutcome,
  createTaskActions,
  createTaskPager,
  dueWords,
  appendTaskPage,
  firstTaskPage,
  signOutFor,
  isTask,
  isTaskPage,
  loadTasks,
  receivedOutcome,
  showFromSearch,
  type Task,
  type TaskPage,
  type TaskQuery,
  type TaskState,
  takenOutcome,
  tasksAddress,
} from "./tasks";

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
const REVIEW_TASK: Task = { ...CONDITION_TASK, kind: "review", dueOn: "2026-12-22", overdue: false, claimId: 7, stage: "in_review", claimStatus: "in review", ownerId: null, owner: null, condition: null };

const RECEIVED: Condition = {
  id: 9,
  claimId: 4,
  title: "Police report",
  reason: "Made-up reason",
  blocking: true,
  status: "received",
  statusNote: null,
  ownerId: 3,
  owner: "Avery Made-up",
  dueOn: "2026-12-20",
  createdBy: "Avery Made-up",
  createdOn: "2026-12-01",
  version: 3,
};
const TAKEN: Claim = {
  id: 7,
  policyNumber: "RD-00000007",
  product: "home",
  holderName: "Ada Rainwater",
  description: "The cellar was flooded",
  status: "in review",
  amountCents: 10_000,
  reportedOn: "2026-07-01",
  channel: "web",
  decidedOn: null,
  ownerId: 4,
  owner: "Morgan Made-up",
};

const pageOf = (data: Task[], extra: Partial<TaskPage> = {}): TaskPage => ({
  data,
  counts: { all: data.length, overdue: 1, condition: 1, deadline: 0, unassigned: 0, review: 1 },
  kinds: ["condition", "deadline", "review"],
  show: null,
  nextCursor: null,
  today: "2026-12-21",
  ...extra,
});

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("a task", () => {
  it.each([CONDITION_TASK, REVIEW_TASK, { ...REVIEW_TASK, kind: "deadline" }, { ...REVIEW_TASK, kind: "unassigned", ownerId: 3, owner: "Avery Made-up" }, { ...CONDITION_TASK, dueOn: null }])(
    "is taken as %j",
    (task) => {
      expect(isTask(task)).toBe(true);
    },
  );

  it.each([
    ["an unknown kind", { ...REVIEW_TASK, kind: "chore" }],
    ["a condition task without its condition", { ...CONDITION_TASK, condition: null }],
    ["a review task with a condition", { ...REVIEW_TASK, condition: CONDITION_TASK.condition }],
    ["a condition without a version", { ...CONDITION_TASK, condition: { ...CONDITION_TASK.condition, version: 0 } }],
    ["a condition id that is not whole", { ...CONDITION_TASK, condition: { ...CONDITION_TASK.condition, id: 1.5 } }],
    ["a due date that is no day", { ...REVIEW_TASK, dueOn: "soon" }],
    ["no overdue", { ...REVIEW_TASK, overdue: undefined }],
    ["no claim", { ...REVIEW_TASK, claimId: 0 }],
  ])("is refused with %s", (_name, task) => {
    expect(isTask(task)).toBe(false);
  });
});

describe("a page of tasks", () => {
  it("is taken with its counts, kinds and day", () => {
    expect(isTaskPage(pageOf([CONDITION_TASK, REVIEW_TASK]))).toBe(true);
    expect(isTaskPage(pageOf([], { kinds: [], show: "overdue", nextCursor: "made-up" }))).toBe(true);
  });

  it.each([
    ["a count that is not whole", { counts: { all: 1.5, overdue: 0, condition: 0, deadline: 0, unassigned: 0, review: 0 } }],
    ["a count missing", { counts: { all: 1, overdue: 0, condition: 0, deadline: 0, unassigned: 0 } }],
    ["an unknown kind", { kinds: ["chore"] }],
    ["an unknown filter", { show: "everything" }],
    ["no day", { today: "today" }],
  ])("is refused with %s", (_name, extra) => {
    expect(isTaskPage({ ...pageOf([CONDITION_TASK]), ...extra })).toBe(false);
  });
});

describe("the filter in the address", () => {
  it.each([
    ["", null],
    ["?show=overdue", "overdue"],
    ["?show=review", "review"],
    ["?show=everything", null],
  ])("of %s is %s", (search, show) => {
    expect(showFromSearch(search)).toBe(show);
  });

  it("makes the address of each filter", () => {
    expect([tasksAddress(null), tasksAddress("overdue"), tasksAddress("unassigned")]).toEqual(["/tasks", "/tasks?show=overdue", "/tasks?show=unassigned"]);
  });
});

describe("the due date", () => {
  it("says overdue before today, due today on it, nothing after it, and no due date without one", () => {
    expect(dueWords({ dueOn: "2026-12-20", overdue: true }, "2026-12-21")).toEqual({ date: "2026-12-20", badge: "Overdue" });
    expect(dueWords({ dueOn: "2026-12-21", overdue: false }, "2026-12-21")).toEqual({ date: "2026-12-21", badge: "Due today" });
    expect(dueWords({ dueOn: "2026-12-22", overdue: false }, "2026-12-21")).toEqual({ date: "2026-12-22", badge: undefined });
    expect(dueWords({ dueOn: null, overdue: false }, "2026-12-21")).toEqual({ date: "No due date", badge: undefined });
  });
});

describe("loading the tasks", () => {
  it("asks for the filter and cursor at the address of the organisation", async () => {
    const fetch = answering(async () => Response.json(pageOf([CONDITION_TASK], { show: "overdue" })));
    const outcome = await loadTasks(1, { show: "overdue", cursor: "made-up" }, new AbortController().signal);
    expect(outcome).toEqual({ kind: "loaded", value: pageOf([CONDITION_TASK], { show: "overdue" }) });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/1/tasks?show=overdue&cursor=made-up");
    await loadTasks(1, { show: null }, new AbortController().signal);
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/v1/organisations/1/tasks");
  });

  it.each([
    [401, { kind: "signed-out" }],
    [404, { kind: "not-available" }],
    [500, { kind: "failed" }],
  ])("reads a %s as %j", async (status, outcome) => {
    answering(async () => Response.json({ error: { code: "made_up", message: "Made up." } }, { status }));
    expect(await loadTasks(1, { show: null }, new AbortController().signal)).toEqual(outcome);
  });

  it.each([
    ["a body of another shape", { data: [] }, null],
    ["a page of another filter", pageOf([CONDITION_TASK], { show: "review" }), null],
    ["a task of another kind than the filter", pageOf([REVIEW_TASK], { show: "condition" }), "condition"],
    ["a task that is not overdue under the overdue filter", pageOf([REVIEW_TASK], { show: "overdue" }), "overdue"],
    ["a task of a kind the person does not get", pageOf([{ ...REVIEW_TASK, kind: "unassigned" }]), null],
  ] as const)("fails on %s", async (_name, body, show) => {
    answering(async () => Response.json(body));
    expect(await loadTasks(1, { show }, new AbortController().signal)).toEqual({ kind: "failed" });
  });

  it("fails when the request throws", async () => {
    answering(async () => Promise.reject(new Error("made-up")));
    expect(await loadTasks(1, { show: null }, new AbortController().signal)).toEqual({ kind: "failed" });
  });
});

/** A pager whose questions wait until the test answers them. */
function pagerOf() {
  const asked: { query: TaskQuery; signal: AbortSignal; answer: (outcome: Outcome<TaskPage>) => void }[] = [];
  const states: TaskState[] = [];
  const pager = createTaskPager(
    (query, signal) =>
      new Promise((resolve) => {
        asked.push({ query, signal, answer: resolve });
      }),
    (state) => states.push(state),
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { pager, asked, last: () => states.at(-1), settle };
}

describe("the pager", () => {
  it("shows page one, then adds the next page", async () => {
    const { pager, asked, last, settle } = pagerOf();
    pager.start("1 ", null);
    expect(last()?.view).toEqual({ kind: "loading" });
    asked[0]?.answer({ kind: "loaded", value: pageOf([CONDITION_TASK], { nextCursor: "next" }) });
    await settle();
    pager.more();
    expect(asked[1]?.query).toEqual({ show: null, cursor: "next" });
    asked[1]?.answer({ kind: "loaded", value: pageOf([REVIEW_TASK]) });
    await settle();
    const view = last()?.view;
    expect(view?.kind === "shown" ? [view.tasks, view.nextCursor] : undefined).toEqual([[CONDITION_TASK, REVIEW_TASK], null]);
  });

  it("drops a late answer of an older list", async () => {
    const { pager, asked, last, settle } = pagerOf();
    pager.start("1 ", null);
    pager.start("1 overdue", "overdue");
    expect(asked[0]?.signal.aborted).toBe(true);
    asked[0]?.answer({ kind: "loaded", value: pageOf([REVIEW_TASK]) });
    await settle();
    expect(last()).toEqual({ key: "1 overdue", generation: 2, view: { kind: "loading" } });
    asked[1]?.answer({ kind: "loaded", value: pageOf([CONDITION_TASK], { show: "overdue" }) });
    await settle();
    expect(last()?.key).toBe("1 overdue");
    expect(last()?.view.kind).toBe("shown");
  });

  it("drops a late next page once page one loaded again", async () => {
    const { pager, asked, last, settle } = pagerOf();
    pager.start("1 ", null);
    asked[0]?.answer({ kind: "loaded", value: pageOf([CONDITION_TASK], { nextCursor: "next" }) });
    await settle();
    pager.more();
    pager.reload();
    asked[1]?.answer({ kind: "loaded", value: pageOf([REVIEW_TASK]) });
    await settle();
    const view = last()?.view;
    expect(view?.kind === "shown" ? [view.tasks, view.freshness] : undefined).toEqual([[CONDITION_TASK], "loading"]);
  });

  it("keeps the rows shown, unusable, while page one loads again, and after it fails, until it comes", async () => {
    const { pager, asked, last, settle } = pagerOf();
    pager.start("1 ", null);
    asked[0]?.answer({ kind: "loaded", value: pageOf([CONDITION_TASK], { nextCursor: "next" }) });
    await settle();
    pager.reload();
    expect(last()?.view).toMatchObject({ kind: "shown", tasks: [CONDITION_TASK], freshness: "loading" });
    pager.more();
    expect(asked).toHaveLength(2);
    asked[1]?.answer({ kind: "failed" });
    await settle();
    expect(last()?.view).toMatchObject({ kind: "shown", tasks: [CONDITION_TASK], freshness: "failed" });
    pager.reload();
    asked[2]?.answer({ kind: "loaded", value: pageOf([REVIEW_TASK]) });
    await settle();
    expect(last()?.view).toMatchObject({ kind: "shown", tasks: [REVIEW_TASK], freshness: "fresh" });
  });

  it("shows a failure of page one without rows, and a sign-out over rows", () => {
    expect(firstTaskPage({ kind: "failed" })).toEqual({ kind: "failed" });
    expect(firstTaskPage({ kind: "not-available" })).toEqual({ kind: "not-available" });
    const shown = firstTaskPage({ kind: "loaded", value: pageOf([CONDITION_TASK]) });
    expect(firstTaskPage({ kind: "signed-out" }, shown)).toEqual({ kind: "signed-out" });
  });
});

describe("the next page", () => {
  it("keeps one row of a task that came again, the newest, as a condition whose due date moved past the cursor", () => {
    const moved: Task = { ...CONDITION_TASK, dueOn: "2026-12-30", overdue: false, condition: { id: 9, title: "Police report", status: "open", version: 3, blocking: true } };
    const shown = firstTaskPage({ kind: "loaded", value: pageOf([CONDITION_TASK, REVIEW_TASK], { nextCursor: "next" }) });
    const view = appendTaskPage(shown, { kind: "loaded", value: pageOf([moved]) });
    expect(view.kind === "shown" ? [view.tasks, view.nextCursor] : undefined).toEqual([[REVIEW_TASK, moved], null]);
  });

  it("adds tasks of another kind on the same claim", () => {
    const deadline: Task = { ...CONDITION_TASK, kind: "deadline", condition: null };
    const shown = firstTaskPage({ kind: "loaded", value: pageOf([CONDITION_TASK], { nextCursor: "next" }) });
    const view = appendTaskPage(shown, { kind: "loaded", value: pageOf([deadline]) });
    expect(view.kind === "shown" ? view.tasks : undefined).toEqual([CONDITION_TASK, deadline]);
  });
});

describe("a sign-out found by an action", () => {
  const first = { kind: "signed-in", name: "Avery Made-up", personId: 3 } as const;
  const again = { kind: "signed-in", name: "Avery Made-up", personId: 3 } as const;

  it("holds for the confirmation it was found under", () => {
    const state = { confirmedBy: first, signedOut: true };
    expect(signOutFor(state, first)).toBe(state);
  });

  it("is cleared by a newer confirmation of the session, so the list it loads shows", () => {
    expect(signOutFor({ confirmedBy: first, signedOut: true }, again)).toEqual({ confirmedBy: again, signedOut: false });
  });
});

describe("the outcome of an action", () => {
  it("of Mark received says what happened, and loads the list again unless it could not be sent", () => {
    expect(receivedOutcome({ kind: "changed", condition: RECEIVED }, "Police report")).toEqual({ message: 'Marked "Police report" as received.', reload: true, signedOut: false });
    expect(receivedOutcome({ kind: "condition-changed" }, "Police report")).toEqual({ message: CONDITION_CHANGED, reload: true, signedOut: false });
    expect(receivedOutcome({ kind: "claim-decided" }, "Police report")).toMatchObject({ reload: true });
    expect(receivedOutcome({ kind: "refused", message: "Your role does not allow this." }, "Police report")).toEqual({ message: "Your role does not allow this.", reload: true, signedOut: false });
    expect(receivedOutcome({ kind: "unconfirmed" }, "Police report")).toEqual({ message: ACTION_UNCONFIRMED, reload: true, signedOut: false });
    expect(receivedOutcome({ kind: "not-available" }, "Police report")).toEqual({ message: ACTION_NOT_AVAILABLE, reload: false, signedOut: false });
    expect(receivedOutcome({ kind: "signed-out" }, "Police report")).toEqual({ message: undefined, reload: false, signedOut: true });
  });

  it("of Take says what happened, and loads the list again unless it could not be sent", () => {
    expect(takenOutcome({ kind: "assigned", claim: TAKEN }, 7)).toEqual({ message: "You now own claim 7.", reload: true, signedOut: false });
    expect(takenOutcome({ kind: "owner-changed" }, 7)).toEqual({ message: OWNER_CHANGED, reload: true, signedOut: false });
    expect(takenOutcome({ kind: "refused", message: "Your role does not allow this." }, 7)).toEqual({ message: "Your role does not allow this.", reload: true, signedOut: false });
    expect(takenOutcome({ kind: "unconfirmed" }, 7)).toEqual({ message: ACTION_UNCONFIRMED, reload: true, signedOut: false });
    expect(takenOutcome({ kind: "not-available" }, 7)).toEqual({ message: ACTION_NOT_AVAILABLE, reload: false, signedOut: false });
    expect(takenOutcome({ kind: "signed-out" }, 7)).toEqual({ message: undefined, reload: false, signedOut: true });
  });
});

describe("the actions", () => {
  it("send one at a time, and hand on the outcome", async () => {
    const handled: ActionOutcome[] = [];
    const busy: boolean[] = [];
    const actions = createTaskActions((outcome) => handled.push(outcome), (value) => busy.push(value));
    let finish: (outcome: ActionOutcome) => void = () => undefined;
    const action = vi.fn(() => new Promise<ActionOutcome>((resolve) => (finish = resolve)));
    expect(actions.run(action)).toBe(true);
    expect(actions.run(action)).toBe(false);
    expect(action).toHaveBeenCalledTimes(1);
    finish({ message: "Made up.", reload: true, signedOut: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect([handled, busy]).toEqual([[{ message: "Made up.", reload: true, signedOut: false }], [true, false]]);
    expect(actions.run(action)).toBe(true);
  });

  it("hand on nothing once the list is gone", async () => {
    const handled: ActionOutcome[] = [];
    const actions = createTaskActions((outcome) => handled.push(outcome), () => undefined);
    actions.run(async () => ({ message: "Made up.", reload: true, signedOut: false }));
    actions.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(handled).toEqual([]);
  });
});
