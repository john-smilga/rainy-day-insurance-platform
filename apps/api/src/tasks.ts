// The work waiting on the signed-in person, worked out on every request from the claims and conditions as they are.
// Nothing is stored: a task goes as soon as its cause does. Which kinds a person gets follows their permissions only.

import { z } from "zod";
import { type Answer, badInput, DEFAULT_LIMIT, limitParam } from "./claims.js";
import type { ErrorAnswer } from "./errors.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID } from "./organisations.js";
import { can, type Permission, ROLES, type Role } from "./roles.js";

/**
 * The kinds of task, in the order a page sorts them on the same due date. `condition`: an open condition the person
 * chases. `deadline`: an undecided claim the person owns that is past its decide-by date. `unassigned`: an undecided
 * claim nobody owns. `review`: an undecided claim in review that the person may decide.
 */
export const TASK_KINDS = ["condition", "deadline", "unassigned", "review"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** What the list can be narrowed to: the overdue tasks, or one kind. */
export const TASK_FILTERS = ["overdue", ...TASK_KINDS] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

/** The permission that gives each kind. */
const KIND_PERMISSIONS: Record<TaskKind, Permission> = {
  condition: "conditions.manage",
  deadline: "claims.own",
  unassigned: "claims.assign",
  review: "claims.decide",
};

/** The due date that stands for none, so tasks without one sort last. */
export const NO_DUE_DATE = "9999-12-31";

/** The kinds the role gets, in the order of `TASK_KINDS`. */
export const kindsFor = (role: Role): TaskKind[] => TASK_KINDS.filter((kind) => can(role, KIND_PERMISSIONS[kind]));

/**
 * Whether the role decides claims as its own work: it may decide and own them. Such a person reviews the claims that
 * are theirs, nobody's, or of an owner whose role is no reviewer role, or who filed them. Another person who may decide only gets the claims no
 * reviewer of the organisation can decide.
 */
export const isReviewer = (role: Role): boolean => can(role, "claims.decide") && can(role, "claims.own");

/** The roles that review claims as their own work, in the order of `ROLES`. */
export const REVIEWER_ROLES: readonly Role[] = ROLES.filter(isReviewer);

/** The condition of a `condition` task, with the version that a move of it names. */
export type TaskCondition = { id: number; title: string; status: string; version: number; blocking: boolean };

/** One task. People are named, never by email. */
export type Task = {
  kind: TaskKind;
  /** The day it is due, or nothing for a condition without one. */
  dueOn: string | null;
  /** Whether the due day is before today in UTC. */
  overdue: boolean;
  claimId: number;
  policyNumber: string;
  holderName: string;
  stage: string;
  claimStatus: string;
  ownerId: number | null;
  /** The name of the claim's owner, or nothing while unassigned. */
  owner: string | null;
  /** The condition, for the `condition` kind only. */
  condition: TaskCondition | null;
};

/** The person's tasks counted, whatever the filter. Kinds the person does not get count 0. */
export type TaskCounts = { all: number; overdue: number } & Record<TaskKind, number>;

/** A page of tasks, with the counts, the kinds the person gets, the filter applied and the day it was worked out for. */
export type TaskPage = { data: Task[]; counts: TaskCounts; kinds: TaskKind[]; show: TaskFilter | null; nextCursor: string | null; today: string };

/** Where a page starts: after the task with this due date (or `NO_DUE_DATE`), kind rank, claim and condition (0 for none). */
export type TaskCursor = { due: string; rank: number; claimId: number; conditionId: number; show: TaskFilter | null };

/** The rank of a kind, its place in `TASK_KINDS`. */
export const rankOf = (kind: TaskKind): number => TASK_KINDS.indexOf(kind);

export const NO_COUNTS: TaskCounts = { all: 0, overdue: 0, condition: 0, deadline: 0, unassigned: 0, review: 0 };

const MESSAGES = {
  show: "Choose one of: overdue, condition, deadline, unassigned, review.",
  cursor: "This page link is not valid. Start again from the first page.",
  limit: "Ask for 1 to 50 tasks at a time.",
} as const;

/** The first day PostgreSQL reads as a date without an era: it has no year 0. */
const FIRST_DAY = "0001-01-01";

const cursorShape = z.object({
  // A day PostgreSQL can read, so a cursor of year 0 answers 400 rather than failing in the database.
  d: z.iso.date().refine((day) => day >= FIRST_DAY),
  k: z.int().min(0).max(TASK_KINDS.length - 1),
  c: z.int().min(1).max(LARGEST_ID),
  n: z.int().min(0).max(LARGEST_ID),
  s: z.enum(TASK_FILTERS).nullable(),
});

/** The cursor as opaque text for the address. */
export function encodeTaskCursor({ due, rank, claimId, conditionId, show }: TaskCursor): string {
  return Buffer.from(JSON.stringify({ d: due, k: rank, c: claimId, n: conditionId, s: show })).toString("base64url");
}

/** The cursor in this text, or nothing when it is not one this API made. */
export function decodeTaskCursor(text: string): TaskCursor | undefined {
  if (!/^[\w-]+$/.test(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = cursorShape.safeParse(value);
  if (!parsed.success) return undefined;
  const { d, k, c, n, s } = parsed.data;
  return { due: d, rank: k, claimId: c, conditionId: n, show: s };
}

// Not strict: other keys of the query are dropped, as in the claims list.
const taskQuery = z.object({
  show: z.enum(TASK_FILTERS).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: limitParam.optional(),
});

export type TaskRequest = { show: TaskFilter | null; after: TaskCursor | undefined; limit: number };

/** The query string of the list, checked. A cursor made under another filter is refused. */
export function readTaskQuery(query: unknown): { ok: true; request: TaskRequest } | { ok: false; answer: ErrorAnswer } {
  const parsed = taskQuery.safeParse(query);
  if (!parsed.success) {
    const [name] = parsed.error.issues[0]?.path ?? [];
    const field = name === "show" || name === "cursor" || name === "limit" ? name : undefined;
    return { ok: false, answer: field === undefined ? badInput(undefined) : badInput(field, MESSAGES[field]) };
  }
  const show = parsed.data.show ?? null;
  const after = parsed.data.cursor === undefined ? undefined : decodeTaskCursor(parsed.data.cursor);
  if (parsed.data.cursor !== undefined && (after === undefined || after.show !== show)) return { ok: false, answer: badInput("cursor", MESSAGES.cursor) };
  return { ok: true, request: { show, after, limit: parsed.data.limit ?? DEFAULT_LIMIT } };
}

/** What one read of the tasks gives: the counts over all of them, and up to `limit` of the page. */
export type TaskRows = { counts: TaskCounts; tasks: Task[] };

export type TaskStore = {
  /**
   * The tasks of one person of the organisation, of these kinds, under the filter, after the cursor, sorted by due date,
   * kind, claim and condition; and their counts over every filter. `reviewer` picks which rule of the review kind
   * applies; `reviewerRoles` are the roles that review claims as their own work, which also tell whether a claim's
   * owner reviews it. `today` is the day in UTC.
   */
  list(
    organisationId: number,
    personId: number,
    kinds: readonly TaskKind[],
    reviewer: boolean,
    reviewerRoles: readonly Role[],
    show: TaskFilter | null,
    after: TaskCursor | undefined,
    limit: number,
    today: string,
  ): Promise<TaskRows>;
};

export type TaskParts = { find: FindOrganisation; tasks: TaskStore };

/**
 * One page of the signed-in person's tasks in the organisation, with their counts. One more row than asked for tells
 * whether another page follows. A role that gets no kind gets an empty page without a query.
 */
export async function answerTasks(
  email: string,
  organisationId: unknown,
  query: unknown,
  { find, tasks }: TaskParts,
  now: () => Date = () => new Date(),
): Promise<Answer<TaskPage>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const read = readTaskQuery(query);
  if (!read.ok) return read.answer;
  const { show, after, limit } = read.request;
  const today = now().toISOString().slice(0, 10);
  const kinds = kindsFor(checked.role);
  if (kinds.length === 0) return { status: 200, body: { data: [], counts: NO_COUNTS, kinds, show, nextCursor: null, today } };
  const rows = await tasks.list(checked.id, checked.personId, kinds, isReviewer(checked.role), REVIEWER_ROLES, show, after, limit + 1, today);
  const data = rows.tasks.slice(0, limit);
  const last = data.at(-1);
  const nextCursor =
    rows.tasks.length > limit && last !== undefined
      ? encodeTaskCursor({ due: last.dueOn ?? NO_DUE_DATE, rank: rankOf(last.kind), claimId: last.claimId, conditionId: last.condition?.id ?? 0, show })
      : null;
  return { status: 200, body: { data, counts: rows.counts, kinds, show, nextCursor, today } };
}
