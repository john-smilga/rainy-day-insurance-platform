import { useEffect, useState } from "react";
import { UNASSIGNED } from "./claim-file";
import { ClaimsGate, SignInLink } from "./claims-pages";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Heading } from "./components/heading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import { moveCondition } from "./conditions";
import { takeClaim } from "./owners";
import { allows } from "./permissions";
import type { Organisation, Session } from "./session";
import { stageLabel } from "./stages";
import {
  createTaskActions,
  createTaskPager,
  dueWords,
  KIND_LABELS,
  loadTasks,
  receivedOutcome,
  showFromSearch,
  type SignOutState,
  signOutFor,
  type Task,
  type TaskFilter,
  type TaskState,
  type TaskView,
  takenOutcome,
  tasksAddress,
} from "./tasks";

export const NO_KINDS = "Your role has no tasks. The claims you can see are on the Claims page.";
export const NOTHING_TO_DO = "Nothing to do here right now.";
export const TASKS_NOT_AVAILABLE = "Tasks are not available yet.";
export const TASKS_FAILED = "The tasks cannot be loaded right now.";
export const TASKS_RELOADING = "Loading the tasks as they are now…";
export const TASKS_NOT_RELOADED = "The tasks as they are now cannot be loaded right now.";

export type TasksAreaProps = {
  view: TaskView;
  /** A message after an action, such as that it was made, or why not. */
  message: string | undefined;
  /** True while an action is on its way: every action is off. */
  busy: boolean;
  canMarkReceived: boolean;
  canTake: boolean;
  onShow: (show: TaskFilter | null) => void;
  onMarkReceived: (task: Task) => void;
  onTake: (task: Task) => void;
  onLoadMore: () => void;
  onRetry: () => void;
};

/** The filter buttons with their counts: all, overdue, then one per kind the person gets. The chosen one is solid. */
function Filters({ view, onShow }: { view: Extract<TaskView, { kind: "shown" }>; onShow: (show: TaskFilter | null) => void }) {
  const { counts, kinds, show } = view.page;
  const choices: { show: TaskFilter | null; label: string; count: number }[] = [
    { show: null, label: "All", count: counts.all },
    { show: "overdue", label: "Overdue", count: counts.overdue },
    ...kinds.map((kind) => ({ show: kind, label: KIND_LABELS[kind], count: counts[kind] })),
  ];
  return (
    <div className="mt-6 flex flex-wrap gap-2">
      {choices.map((choice) =>
        choice.show === show ? (
          <Button key={choice.label} onClick={() => onShow(choice.show)}>
            {choice.label} ({choice.count})
          </Button>
        ) : (
          <Button key={choice.label} outline onClick={() => onShow(choice.show)}>
            {choice.label} ({choice.count})
          </Button>
        ),
      )}
    </div>
  );
}

/** What the task is about, under its kind. */
function TaskDetails({ task }: { task: Task }) {
  if (task.condition !== null) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
        <span>
          "{task.condition.title}" on claim {task.claimId}
        </span>
        {task.condition.blocking && <Badge color="red">Blocking</Badge>}
      </div>
    );
  }
  const parts = [`Claim ${task.claimId}`, task.policyNumber, task.holderName, stageLabel(task.stage)];
  if (task.kind === "review") parts.push(task.owner ?? UNASSIGNED);
  return <div className="text-sm text-zinc-500 dark:text-zinc-400">{parts.join(" · ")}</div>;
}

/** The list, its filters and its actions. Without state, so a test can draw it. */
export function TasksArea({ view, message, busy, canMarkReceived, canTake, onShow, onMarkReceived, onTake, onLoadMore, onRetry }: TasksAreaProps) {
  if (view.kind === "loading") return <Text className="mt-4">Loading…</Text>;
  if (view.kind === "signed-out") return <SignInLink what="your tasks" />;
  if (view.kind === "not-available") return <Text className="mt-4">{TASKS_NOT_AVAILABLE}</Text>;
  if (view.kind === "failed") {
    return (
      <div className="mt-4 flex flex-col items-start gap-4">
        <Text>{TASKS_FAILED}</Text>
        <Button outline onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (view.page.kinds.length === 0) return <Text className="mt-4">{NO_KINDS}</Text>;
  // Until the list is the list as it is now, nothing in it can be acted on.
  const off = busy || view.freshness !== "fresh";
  const { today } = view.page;
  return (
    <>
      <Filters view={view} onShow={onShow} />
      {message !== undefined && <Text className="mt-4">{message}</Text>}
      {view.freshness === "loading" && <Text className="mt-4">{TASKS_RELOADING}</Text>}
      {view.freshness === "failed" && (
        <div className="mt-4 flex flex-col items-start gap-4">
          <Text>{TASKS_NOT_RELOADED}</Text>
          <Button outline onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      {view.tasks.length === 0 ? (
        <Text className="mt-4">{NOTHING_TO_DO}</Text>
      ) : (
        <Table className="mt-4">
          <TableHead>
            <TableRow>
              <TableHeader>Due</TableHeader>
              <TableHeader>Task</TableHeader>
              <TableHeader className="text-right">Actions</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {view.tasks.map((task) => {
              const due = dueWords(task, today);
              return (
                <TableRow key={`${task.kind} ${task.claimId} ${task.condition?.id ?? 0}`}>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="tabular-nums">{due.date}</span>
                      {due.badge === "Overdue" && <Badge color="red">Overdue</Badge>}
                      {due.badge === "Due today" && <Badge color="amber">Due today</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="font-medium">{KIND_LABELS[task.kind]}</div>
                    <TaskDetails task={task} />
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      {task.kind === "condition" && task.condition?.status === "open" && canMarkReceived && (
                        <Button outline disabled={off} onClick={() => onMarkReceived(task)}>
                          Mark received
                        </Button>
                      )}
                      {task.kind === "review" && task.ownerId === null && canTake && (
                        <Button outline disabled={off} onClick={() => onTake(task)}>
                          Take
                        </Button>
                      )}
                      <Button plain href={`/claims/${task.claimId}`}>
                        Open
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {view.more === "failed" && <Text className="mt-4">The next tasks cannot be loaded right now. Try again.</Text>}
      {view.nextCursor !== null && (
        <div className="mt-6 flex justify-center">
          <Button outline onClick={onLoadMore} disabled={view.more === "loading" || view.freshness !== "fresh"}>
            {view.more === "loading" ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * The person's tasks in their organisation. The filter is kept in the address. `confirmedBy` changes each time the
 * session confirms the same person again, which loads page one again, and gives the permissions of this moment.
 */
function TaskList({ organisation, confirmedBy }: { organisation: Organisation; confirmedBy: Session }) {
  const [search, setSearch] = useState(() => window.location.search);
  const show = showFromSearch(search);
  const key = `${organisation.id} ${show ?? ""}`;
  const [state, setState] = useState<TaskState>();
  const [pager] = useState(() => createTaskPager((query, signal) => loadTasks(organisation.id, query, signal), setState));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [signOut, setSignOut] = useState<SignOutState>({ confirmedBy, signedOut: false });
  // A new confirmation of the session clears a sign-out an action found, as the list loads again for it.
  const current = signOutFor(signOut, confirmedBy);
  if (current !== signOut) setSignOut(current);
  const [actions] = useState(() =>
    createTaskActions(
      (outcome) => {
        setMessage(outcome.message);
        if (outcome.signedOut) setSignOut((state) => ({ ...state, signedOut: true }));
        if (outcome.reload) pager.reload();
      },
      setBusy,
    ),
  );
  // Only what belongs to this organisation and this filter counts, so a late answer for another never shows.
  const view: TaskView = current.signedOut ? { kind: "signed-out" } : state?.key === key ? state.view : { kind: "loading" };
  const personId = confirmedBy.kind === "signed-in" ? confirmedBy.personId : undefined;

  useEffect(() => {
    pager.start(key, show);
  }, [pager, key, show, confirmedBy]);
  useEffect(() => {
    actions.start();
    return () => {
      actions.stop();
      pager.stop();
    };
  }, [actions, pager]);

  const choose = (next: TaskFilter | null) => {
    window.history.replaceState(null, "", tasksAddress(next));
    setSearch(window.location.search);
    setMessage(undefined);
  };

  return (
    <TasksArea
      view={view}
      message={message}
      busy={busy}
      canMarkReceived={allows(confirmedBy, "conditions.manage")}
      canTake={allows(confirmedBy, "claims.own")}
      onShow={choose}
      onMarkReceived={(task) => {
        const { condition } = task;
        if (condition === null) return;
        actions.run(async () =>
          receivedOutcome(await moveCondition(organisation.id, { id: condition.id, claimId: task.claimId, version: condition.version, status: "open" }, "received"), condition.title),
        );
      }}
      onTake={(task) => {
        actions.run(async () => takenOutcome(await takeClaim(organisation.id, task.claimId, personId), task.claimId));
      }}
      onLoadMore={() => pager.more()}
      onRetry={() => (view.kind === "shown" ? pager.reload() : pager.start(key, show))}
    />
  );
}

export function TasksPage({ session }: { session: Session | "loading" }) {
  return (
    <>
      <Heading>My tasks</Heading>
      <ClaimsGate session={session}>{(organisation, confirmedBy) => <TaskList organisation={organisation} confirmedBy={confirmedBy} />}</ClaimsGate>
    </>
  );
}
