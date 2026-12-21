import { api } from "./api";
import type { Outcome } from "./claims";
import { type ConditionResult, conditionMessage } from "./conditions";
import { OWNER_CHANGED, type OwnerResult } from "./owners";
import type { Session } from "./session";

/** The kinds of task, in the order the API sorts them on the same due date. The API keeps the same list. */
export const TASK_KINDS = ["condition", "deadline", "unassigned", "review"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** What the list can be narrowed to: the overdue tasks, or one kind. */
export const TASK_FILTERS = ["overdue", ...TASK_KINDS] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

/** The condition of a `condition` task, with the version a move of it names. */
export type TaskCondition = { id: number; title: string; status: string; version: number; blocking: boolean };

/** One task, as the API gives it. */
export type Task = {
  kind: TaskKind;
  dueOn: string | null;
  overdue: boolean;
  claimId: number;
  policyNumber: string;
  holderName: string;
  stage: string;
  claimStatus: string;
  ownerId: number | null;
  owner: string | null;
  condition: TaskCondition | null;
};

export type TaskCounts = { all: number; overdue: number } & Record<TaskKind, number>;

/** A page of tasks, with the counts over all of them, the kinds the person gets, the filter applied and the day in UTC. */
export type TaskPage = { data: Task[]; counts: TaskCounts; kinds: TaskKind[]; show: TaskFilter | null; nextCursor: string | null; today: string };

/** The name of each kind, as the page shows it. */
export const KIND_LABELS: Record<TaskKind, string> = {
  condition: "Condition to chase",
  deadline: "Past its decide-by date",
  unassigned: "Needs an owner",
  review: "Needs review",
};

const TIMEOUT_MS = 8_000;

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isPositiveId = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const isCount = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isDay = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
export const isTaskKind = (value: unknown): value is TaskKind => TASK_KINDS.some((kind) => kind === value);
export const isTaskFilter = (value: unknown): value is TaskFilter => TASK_FILTERS.some((filter) => filter === value);

function isTaskCondition(value: unknown): value is TaskCondition {
  const fields = fieldsOf(value);
  return (
    fields !== undefined &&
    isPositiveId(fields.get("id")) &&
    isPositiveId(fields.get("version")) &&
    typeof fields.get("title") === "string" &&
    typeof fields.get("status") === "string" &&
    typeof fields.get("blocking") === "boolean"
  );
}

/** A task of a known kind, with its condition exactly when it is of the `condition` kind. */
export function isTask(value: unknown): value is Task {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const kind = fields.get("kind");
  const dueOn = fields.get("dueOn");
  const ownerId = fields.get("ownerId");
  const owner = fields.get("owner");
  const condition = fields.get("condition");
  return (
    isTaskKind(kind) &&
    (dueOn === null || isDay(dueOn)) &&
    typeof fields.get("overdue") === "boolean" &&
    isPositiveId(fields.get("claimId")) &&
    ["policyNumber", "holderName", "stage", "claimStatus"].every((name) => typeof fields.get(name) === "string") &&
    (ownerId === null || isPositiveId(ownerId)) &&
    (owner === null || typeof owner === "string") &&
    (kind === "condition" ? isTaskCondition(condition) : condition === null)
  );
}

function isTaskCounts(value: unknown): value is TaskCounts {
  const fields = fieldsOf(value);
  return fields !== undefined && ["all", "overdue", ...TASK_KINDS].every((name) => isCount(fields.get(name)));
}

export function isTaskPage(value: unknown): value is TaskPage {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const data = fields.get("data");
  const kinds = fields.get("kinds");
  const show = fields.get("show");
  const nextCursor = fields.get("nextCursor");
  return (
    Array.isArray(data) &&
    data.every(isTask) &&
    isTaskCounts(fields.get("counts")) &&
    Array.isArray(kinds) &&
    kinds.every(isTaskKind) &&
    (show === null || isTaskFilter(show)) &&
    (nextCursor === null || typeof nextCursor === "string") &&
    isDay(fields.get("today"))
  );
}

/** Whether every task of the page is one the filter asked for, under the filter asked for. */
export function fitsFilter(page: TaskPage, show: TaskFilter | null): boolean {
  if (page.show !== show) return false;
  return page.data.every((task) => page.kinds.includes(task.kind) && (show === null || (show === "overdue" ? task.overdue : task.kind === show)));
}

/** The filter in the address, such as `?show=overdue`. Anything else means none. */
export function showFromSearch(search: string): TaskFilter | null {
  const show = new URLSearchParams(search).get("show");
  return isTaskFilter(show) ? show : null;
}

/** The address of the list with this filter. */
export const tasksAddress = (show: TaskFilter | null) => (show === null ? "/tasks" : `/tasks?show=${show}`);

export type TaskQuery = { show: TaskFilter | null; cursor?: string | undefined };

/**
 * One page of the signed-in person's tasks. Any 404 is an API without tasks, such as an older one. A page that is not of
 * the filter asked for is a failure.
 */
export async function loadTasks(organisationId: number, { show, cursor }: TaskQuery, signal: AbortSignal): Promise<Outcome<TaskPage>> {
  const query = new URLSearchParams();
  if (show !== null) query.set("show", show);
  if (cursor !== undefined) query.set("cursor", cursor);
  const search = query.size > 0 ? `?${query.toString()}` : "";
  try {
    const response = await api(`/api/v1/organisations/${organisationId}/tasks${search}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body: unknown = await response.json().catch(() => undefined);
    return response.ok && isTaskPage(body) && fitsFilter(body, show) ? { kind: "loaded", value: body } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** How a task's due date shows: the date, or none, with a badge when it is overdue or due today. */
export function dueWords(task: Pick<Task, "dueOn" | "overdue">, today: string): { date: string; badge: "Overdue" | "Due today" | undefined } {
  if (task.dueOn === null) return { date: "No due date", badge: undefined };
  if (task.overdue || task.dueOn < today) return { date: task.dueOn, badge: "Overdue" };
  return { date: task.dueOn, badge: task.dueOn === today ? "Due today" : undefined };
}

/**
 * Whether the list shown is the list as it is now: "loading" while page one loads again, as after an action, and
 * "failed" when that load failed. Until it is "fresh", nothing in the list can be acted on.
 */
export type Freshness = "fresh" | "loading" | "failed";

/** What the list shows. "more" is the state of the next page that was asked for. */
export type TaskView =
  | { kind: "loading" }
  | { kind: "shown"; page: TaskPage; tasks: Task[]; nextCursor: string | null; more: "idle" | "loading" | "failed"; freshness: Freshness }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "failed" };

/** The list of one organisation under one filter, and which first-page question it came from. */
export type TaskState = { key: string; generation: number; view: TaskView };

/**
 * The view of page one. A failure while older rows are shown keeps them, unusable, so the person can try again; a person
 * signed out or an API without tasks replaces them.
 */
export function firstTaskPage(outcome: Outcome<TaskPage>, shown?: TaskView): TaskView {
  if (outcome.kind === "loaded") {
    const page = outcome.value;
    return { kind: "shown", page, tasks: page.data, nextCursor: page.nextCursor, more: "idle", freshness: "fresh" };
  }
  if (outcome.kind === "signed-out") return { kind: "signed-out" };
  if (outcome.kind === "failed" && shown?.kind === "shown") return { ...shown, more: "idle", freshness: "failed" };
  return outcome.kind === "failed" ? { kind: "failed" } : { kind: "not-available" };
}

/** The key of a task: its kind, claim and condition. One task shows once. */
export const taskKey = (task: Pick<Task, "kind" | "claimId" | "condition">) => `${task.kind} ${task.claimId} ${task.condition?.id ?? 0}`;

/**
 * Adds the next page below the tasks shown. The list is live, so a task can come again on a later page, as a condition
 * whose due date moved past the cursor: the newest row stays, in its new place, and the older one goes. A failure keeps
 * the tasks shown, and lets the person try again.
 */
export function appendTaskPage(view: TaskView, outcome: Outcome<TaskPage>): TaskView {
  if (view.kind !== "shown") return view;
  if (outcome.kind === "signed-out") return { kind: "signed-out" };
  if (outcome.kind !== "loaded") return { ...view, more: "failed" };
  const { value } = outcome;
  const newer = new Set(value.data.map(taskKey));
  const kept = view.tasks.filter((task) => !newer.has(taskKey(task)));
  return { ...view, page: value, tasks: [...kept, ...value.data], nextCursor: value.nextCursor, more: "idle" };
}

/**
 * Loads page one of a list and then its next pages. A new list, or page one loaded again, cancels every question asked
 * before, and an answer of an older question is never shown.
 */
export function createTaskPager(load: (query: TaskQuery, signal: AbortSignal) => Promise<Outcome<TaskPage>>, show: (state: TaskState) => void) {
  let controller = new AbortController();
  let generation = 0;
  let filter: TaskFilter | null = null;
  let state: TaskState | undefined;
  const set = (next: TaskState) => {
    state = next;
    show(next);
  };
  const first = (key: string, keep: boolean) => {
    controller.abort();
    controller = new AbortController();
    const { signal } = controller;
    generation += 1;
    const started = generation;
    const asked = filter;
    const before = keep && state?.key === key ? state.view : undefined;
    set({ key, generation: started, view: before?.kind === "shown" ? { ...before, more: "idle", freshness: "loading" } : { kind: "loading" } });
    void load({ show: asked }, signal).then((outcome) => {
      if (!signal.aborted && generation === started) set({ key, generation: started, view: firstTaskPage(outcome, state?.view) });
    });
  };
  return {
    /** Page one of a new list. */
    start(key: string, nextFilter: TaskFilter | null): void {
      filter = nextFilter;
      first(key, false);
    },
    /** Page one of the same list again, keeping the rows shown, unusable, until it comes. */
    reload(): void {
      if (state !== undefined) first(state.key, true);
    },
    more(): void {
      if (state === undefined || state.view.kind !== "shown" || state.view.nextCursor === null || state.view.more === "loading" || state.view.freshness !== "fresh") return;
      const { key, generation: asked } = state;
      const cursor = state.view.nextCursor;
      set({ ...state, view: { ...state.view, more: "loading" } });
      const { signal } = controller;
      void load({ show: filter, cursor }, signal).then((outcome) => {
        const current = state !== undefined && state.key === key && state.generation === asked && state.view.kind === "shown" && state.view.nextCursor === cursor;
        if (!signal.aborted && current && state !== undefined) set({ ...state, view: appendTaskPage(state.view, outcome) });
      });
    },
    stop(): void {
      controller.abort();
    },
  };
}

/**
 * Whether an action found the person signed out, for the session confirmation it happened under. A newer confirmation
 * of the same person, which also loads the list again, clears it.
 */
export type SignOutState = { confirmedBy: Session; signedOut: boolean };

/** The state for this confirmation: the same as before, or a fresh one when the confirmation is new. */
export const signOutFor = (state: SignOutState, confirmedBy: Session): SignOutState => (state.confirmedBy === confirmedBy ? state : { confirmedBy, signedOut: false });

export const ACTION_NOT_AVAILABLE = "This action is not available right now.";
export const ACTION_UNCONFIRMED = "We could not confirm the change. The list is loaded again to show where things stand.";

/** What an action on a task came to: the message to show, whether the list loads again, and whether the person is signed out. */
export type ActionOutcome = { message: string | undefined; reload: boolean; signedOut: boolean };

/** The outcome of "Mark received" on a condition task. */
export function receivedOutcome(result: ConditionResult, title: string): ActionOutcome {
  if (result.kind === "changed") return { message: `Marked "${title}" as received.`, reload: true, signedOut: false };
  if (result.kind === "signed-out") return { message: undefined, reload: false, signedOut: true };
  if (result.kind === "not-available" || result.kind === "evidence-not-available") return { message: ACTION_NOT_AVAILABLE, reload: false, signedOut: false };
  if (result.kind === "unconfirmed") return { message: ACTION_UNCONFIRMED, reload: true, signedOut: false };
  // Someone came first, or the request was refused: its message, and the list as it is now.
  return { message: conditionMessage(result), reload: true, signedOut: false };
}

/** The outcome of "Take" on a review task. */
export function takenOutcome(result: OwnerResult, claimId: number): ActionOutcome {
  if (result.kind === "assigned") return { message: `You now own claim ${claimId}.`, reload: true, signedOut: false };
  if (result.kind === "signed-out") return { message: undefined, reload: false, signedOut: true };
  if (result.kind === "not-available") return { message: ACTION_NOT_AVAILABLE, reload: false, signedOut: false };
  if (result.kind === "unconfirmed") return { message: ACTION_UNCONFIRMED, reload: true, signedOut: false };
  if (result.kind === "owner-changed") return { message: OWNER_CHANGED, reload: true, signedOut: false };
  return { message: result.message, reload: true, signedOut: false };
}

/**
 * Sends one action at a time: another is ignored while one is on its way, so a double click sends one. Its outcome is
 * handed on only while the list is there.
 */
export function createTaskActions(handle: (outcome: ActionOutcome) => void, onBusy: (busy: boolean) => void) {
  let busy = false;
  let active = true;
  return {
    run(action: () => Promise<ActionOutcome>): boolean {
      if (busy) return false;
      busy = true;
      onBusy(true);
      void action().then((outcome) => {
        busy = false;
        if (!active) return;
        onBusy(false);
        handle(outcome);
      });
      return true;
    },
    stop(): void {
      active = false;
    },
    start(): void {
      active = true;
    },
  };
}
