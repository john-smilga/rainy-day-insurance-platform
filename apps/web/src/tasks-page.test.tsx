import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  NO_KINDS,
  NOTHING_TO_DO,
  TASKS_FAILED,
  TASKS_NOT_AVAILABLE,
  TASKS_NOT_RELOADED,
  TASKS_RELOADING,
  TasksArea,
  type TasksAreaProps,
  TasksPage,
} from "./tasks-page";
import type { Task, TaskPage, TaskView } from "./tasks";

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
const DEADLINE_TASK: Task = { ...CONDITION_TASK, kind: "deadline", dueOn: "2026-12-21", overdue: false, claimId: 5, stage: "in_review", condition: null };
const REVIEW_TASK: Task = { ...CONDITION_TASK, kind: "review", dueOn: "2026-12-30", overdue: false, claimId: 7, stage: "in_review", ownerId: null, owner: null, condition: null };
const OWNED_REVIEW: Task = { ...REVIEW_TASK, claimId: 8, ownerId: 6, owner: "Taylor Made-up" };
const UNDATED: Task = { ...CONDITION_TASK, dueOn: null, overdue: false, condition: { id: 12, title: "Repair estimate", status: "open", version: 1, blocking: false } };

const PAGE: TaskPage = {
  data: [CONDITION_TASK, DEADLINE_TASK, REVIEW_TASK, OWNED_REVIEW, UNDATED],
  counts: { all: 5, overdue: 1, condition: 2, deadline: 1, unassigned: 0, review: 2 },
  kinds: ["condition", "deadline", "review"],
  show: null,
  nextCursor: null,
  today: "2026-12-21",
};

const shown = (page: TaskPage = PAGE, extra: Partial<Extract<TaskView, { kind: "shown" }>> = {}): TaskView => ({
  kind: "shown",
  page,
  tasks: page.data,
  nextCursor: page.nextCursor,
  more: "idle",
  freshness: "fresh",
  ...extra,
});

const draw = (props: Partial<TasksAreaProps> = {}) =>
  renderToStaticMarkup(
    <TasksArea
      view={shown()}
      message={undefined}
      busy={false}
      canMarkReceived
      canTake
      onShow={() => undefined}
      onMarkReceived={() => undefined}
      onTake={() => undefined}
      onLoadMore={() => undefined}
      onRetry={() => undefined}
      {...props}
    />,
  );

const textOf = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&quot;", "\"");
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((match) => textOf(match[2] ?? ""));
const disabledButtons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].filter((match) => / disabled=""/.test(match[1] ?? "")).map((match) => textOf(match[2] ?? ""));
const rows = (html: string) => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((match) => match[1] ?? "");

describe("the task page", () => {
  it("is headed My tasks, and asks to sign in first", () => {
    const html = renderToStaticMarkup(<TasksPage session={{ kind: "signed-out" }} />);
    expect(html).toContain("My tasks");
    expect(html).toContain('href="/sign-in"');
  });

  it("offers a filter for all, overdue, and each kind the person gets, with counts, the chosen one solid", () => {
    const html = draw({ view: shown({ ...PAGE, show: "overdue", data: [CONDITION_TASK] }) });
    const filters = buttons(html).slice(0, 5);
    expect(filters).toEqual(["All (5)", "Overdue (1)", "Condition to chase (2)", "Past its decide-by date (1)", "Needs review (2)"]);
    expect(html).not.toContain("Needs an owner");
    const solid = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].filter((match) => !/border-zinc-950\/10/.test(match[1] ?? "")).map((match) => textOf(match[2] ?? ""));
    expect(solid).toContain("Overdue (1)");
    expect(solid).not.toContain("All (5)");
  });

  it("shows each task with its due date and badge, its kind and what it is about", () => {
    const [condition, deadline, review, owned, undated] = rows(draw());
    expect(textOf(condition ?? "")).toContain("2026-12-20");
    expect(condition).toContain("Overdue");
    expect(textOf(condition ?? "")).toContain('Condition to chase"Police report" on claim 4');
    expect(condition).toContain(">Blocking<");
    expect(deadline).toContain("Due today");
    expect(textOf(deadline ?? "")).toContain("Past its decide-by date");
    expect(textOf(deadline ?? "")).toContain("Claim 5 · RD-00000004 · Edda Thunderby · In review");
    expect(textOf(review ?? "")).toContain("Needs review");
    expect(textOf(review ?? "")).toContain("Claim 7 · RD-00000004 · Edda Thunderby · In review · Unassigned");
    expect(review).not.toContain("Overdue");
    expect(review).not.toContain("Due today");
    expect(textOf(owned ?? "")).toContain("· Taylor Made-up");
    expect(textOf(undated ?? "")).toContain("No due date");
    expect(undated).not.toContain(">Blocking<");
  });

  it("offers Mark received on condition tasks and Take on review tasks without an owner, and Open on every task", () => {
    const [condition, deadline, review, owned, undated] = rows(draw()).map(buttons);
    expect(condition).toEqual(["Mark received"]);
    expect(deadline).toEqual([]);
    expect(review).toEqual(["Take"]);
    expect(owned).toEqual([]);
    expect(undated).toEqual(["Mark received"]);
    const html = draw();
    for (const id of [4, 5, 7, 8]) expect(html).toContain(`href="/claims/${id}"`);
    expect([...html.matchAll(/>Open</g)]).toHaveLength(5);
  });

  it("offers no Mark received without conditions.manage, and no Take without claims.own", () => {
    const html = draw({ canMarkReceived: false, canTake: false });
    expect(buttons(html)).not.toContain("Mark received");
    expect(buttons(html)).not.toContain("Take");
  });

  it("offers no Mark received on a condition that is not open", () => {
    const received = { ...CONDITION_TASK, condition: { ...CONDITION_TASK.condition, id: 9, title: "Police report", status: "received", version: 3, blocking: true } };
    expect(buttons(draw({ view: shown({ ...PAGE, data: [received] }) }))).not.toContain("Mark received");
  });

  it("turns every action off while one is on its way, and while the list loads again", () => {
    for (const html of [draw({ busy: true }), draw({ view: shown(PAGE, { freshness: "loading" }) })]) {
      expect(disabledButtons(html)).toEqual(["Mark received", "Take", "Mark received"]);
    }
    expect(disabledButtons(draw())).toEqual([]);
    expect(draw({ view: shown(PAGE, { freshness: "loading" }) })).toContain(TASKS_RELOADING);
  });

  it("keeps the list unusable after loading it again failed, with a way to try again", () => {
    const html = draw({ view: shown(PAGE, { freshness: "failed" }) });
    expect(html).toContain(TASKS_NOT_RELOADED);
    expect(buttons(html)).toContain("Try again");
    expect(disabledButtons(html)).toEqual(["Mark received", "Take", "Mark received"]);
  });

  it("shows the message of the last action", () => {
    expect(draw({ message: 'Marked "Police report" as received.' })).toContain("Marked &quot;Police report&quot; as received.");
  });

  it("offers Load more when another page follows, off while it loads", () => {
    expect(buttons(draw())).not.toContain("Load more");
    const more = draw({ view: shown({ ...PAGE, nextCursor: "next" }) });
    expect(buttons(more)).toContain("Load more");
    expect(disabledButtons(draw({ view: shown({ ...PAGE, nextCursor: "next" }, { more: "loading" }) }))).toContain("Loading…");
    expect(draw({ view: shown({ ...PAGE, nextCursor: "next" }, { more: "failed" }) })).toContain("The next tasks cannot be loaded right now.");
  });

  it("says when the role has no tasks, and when there is nothing to do", () => {
    const none = draw({ view: shown({ ...PAGE, data: [], kinds: [], counts: { all: 0, overdue: 0, condition: 0, deadline: 0, unassigned: 0, review: 0 } }) });
    expect(none).toContain(NO_KINDS);
    expect(buttons(none)).toEqual([]);
    const empty = draw({ view: shown({ ...PAGE, data: [] }) });
    expect(empty).toContain(NOTHING_TO_DO);
    expect(buttons(empty)).toHaveLength(5);
  });

  it("says when tasks are not available, cannot be loaded, are loading, or need a sign-in", () => {
    expect(draw({ view: { kind: "not-available" } })).toContain(TASKS_NOT_AVAILABLE);
    const failed = draw({ view: { kind: "failed" } });
    expect(failed).toContain(TASKS_FAILED);
    expect(buttons(failed)).toEqual(["Try again"]);
    expect(draw({ view: { kind: "loading" } })).toContain("Loading…");
    expect(draw({ view: { kind: "signed-out" } })).toContain('href="/sign-in"');
  });
});
