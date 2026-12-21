import { z } from "zod";
import type { Query } from "./fill-database.js";
import { NO_DUE_DATE, type Task, TASK_KINDS, type TaskStore } from "./tasks.js";

// The values: $1 the organisation, $2 the person, $3 to $6 whether the person gets each kind, $7 today in UTC, $8 the
// filter, $9 to $12 the cursor, $13 the most rows, $14 whether the person is a reviewer, $15 the reviewer roles.
//
// Every part names the organisation on `claims`, and on `claim_conditions` too, and every join names it as well. The
// counts and the page come from one statement, so they always agree with each other.
//
// The review part leaves out the person's own filings: nobody decides a claim they filed. A reviewer gets the claims
// owned by them, by nobody, or by someone who does not review them as their own work, because their role is not a
// reviewer role, as a handler or someone who became a manager, or because they filed it; a claim of their own that is past its decide-by date shows once, as a deadline. Anyone else who may decide gets
// only the claims no reviewer of the organisation other than the filer can decide.
export const TASKS = `
  WITH tasks AS (
    SELECT 'condition'::text AS kind, 0 AS rank, claim_conditions.claim_id, claim_conditions.id AS condition_id, claim_conditions.due_on
    FROM claim_conditions
    JOIN claims ON claims.tenant_id = claim_conditions.tenant_id AND claims.id = claim_conditions.claim_id
    WHERE $3::boolean AND claim_conditions.tenant_id = $1 AND claims.tenant_id = $1
      AND claim_conditions.owner_id = $2::int AND claim_conditions.status = 'open' AND claims.status IN ('open', 'in review')
    UNION ALL
    SELECT 'deadline', 1, claims.id, 0, claims.decide_by
    FROM claims
    WHERE $4::boolean AND claims.tenant_id = $1 AND claims.owner_id = $2::int AND claims.status IN ('open', 'in review') AND claims.decide_by < $7::date
    UNION ALL
    SELECT 'unassigned', 2, claims.id, 0, claims.assign_by
    FROM claims
    WHERE $5::boolean AND claims.tenant_id = $1 AND claims.owner_id IS NULL AND claims.status IN ('open', 'in review')
    UNION ALL
    SELECT 'review', 3, claims.id, 0, claims.decide_by
    FROM claims
    LEFT JOIN people AS claim_owners ON claim_owners.tenant_id = claims.tenant_id AND claim_owners.id = claims.owner_id
    WHERE $6::boolean AND claims.tenant_id = $1 AND claims.stage = 'in_review' AND claims.status IN ('open', 'in review')
      AND claims.filed_by IS DISTINCT FROM $2::int
      AND (
        (
          $14::boolean
          AND (claims.owner_id IS NULL OR claims.owner_id = $2::int OR claim_owners.role <> ALL($15::text[]) OR claims.owner_id = claims.filed_by)
          AND NOT (claims.owner_id IS NOT DISTINCT FROM $2::int AND claims.decide_by IS NOT NULL AND claims.decide_by < $7::date)
        )
        OR (
          NOT $14::boolean
          AND NOT EXISTS (
            SELECT 1 FROM people AS reviewers
            WHERE reviewers.tenant_id = $1 AND reviewers.role = ANY($15::text[]) AND reviewers.id IS DISTINCT FROM claims.filed_by
          )
        )
      )
  ),
  counted AS (
    SELECT
      count(*)::int AS count_all,
      count(*) FILTER (WHERE due_on < $7::date)::int AS count_overdue,
      count(*) FILTER (WHERE kind = 'condition')::int AS count_condition,
      count(*) FILTER (WHERE kind = 'deadline')::int AS count_deadline,
      count(*) FILTER (WHERE kind = 'unassigned')::int AS count_unassigned,
      count(*) FILTER (WHERE kind = 'review')::int AS count_review
    FROM tasks
  ),
  page AS (
    SELECT kind, rank, claim_id, condition_id, due_on
    FROM tasks
    WHERE ($8::text IS NULL OR ($8::text = 'overdue' AND due_on < $7::date) OR kind = $8::text)
      AND ($9::date IS NULL OR (coalesce(due_on, DATE '${NO_DUE_DATE}'), rank, claim_id, condition_id) > ($9::date, $10::int, $11::int, $12::int))
    ORDER BY coalesce(due_on, DATE '${NO_DUE_DATE}'), rank, claim_id, condition_id
    LIMIT $13
  )
  SELECT
    counted.count_all, counted.count_overdue, counted.count_condition, counted.count_deadline, counted.count_unassigned, counted.count_review,
    page.kind,
    page.due_on::text AS "dueOn",
    coalesce(page.due_on < $7::date, false) AS overdue,
    page.claim_id AS "claimId",
    policies.policy_number AS "policyNumber",
    policies.holder_name AS "holderName",
    claims.stage,
    claims.status AS "claimStatus",
    claims.owner_id AS "ownerId",
    owners.name AS owner,
    claim_conditions.id AS "conditionId",
    claim_conditions.title AS "conditionTitle",
    claim_conditions.status AS "conditionStatus",
    claim_conditions.version AS "conditionVersion",
    claim_conditions.blocking AS "conditionBlocking"
  FROM counted
  LEFT JOIN (
    page
    JOIN claims ON claims.tenant_id = $1 AND claims.id = page.claim_id
    JOIN policies ON policies.tenant_id = claims.tenant_id AND policies.id = claims.policy_id
    LEFT JOIN people AS owners ON owners.tenant_id = claims.tenant_id AND owners.id = claims.owner_id
    LEFT JOIN claim_conditions ON claim_conditions.tenant_id = $1 AND claim_conditions.claim_id = page.claim_id AND claim_conditions.id = page.condition_id
  ) ON true
  ORDER BY coalesce(page.due_on, DATE '${NO_DUE_DATE}'), page.rank, page.claim_id, page.condition_id
`;

const count = z.int().min(0);

const taskRow = z.object({
  count_all: count,
  count_overdue: count,
  count_condition: count,
  count_deadline: count,
  count_unassigned: count,
  count_review: count,
  kind: z.enum(TASK_KINDS).nullable(),
  dueOn: z.string().nullable(),
  overdue: z.boolean(),
  claimId: z.int().nullable(),
  policyNumber: z.string().nullable(),
  holderName: z.string().nullable(),
  stage: z.string().nullable(),
  claimStatus: z.string().nullable(),
  ownerId: z.int().nullable(),
  owner: z.string().nullable(),
  conditionId: z.int().nullable(),
  conditionTitle: z.string().nullable(),
  conditionStatus: z.string().nullable(),
  conditionVersion: z.int().min(1).nullable(),
  conditionBlocking: z.boolean().nullable(),
});

type TaskRow = z.infer<typeof taskRow>;

/** The task of a row, or nothing for the one row of an empty page. Any other shape fails. */
function taskOf(row: TaskRow): Task | undefined {
  const { kind, claimId, policyNumber, holderName, stage, claimStatus } = row;
  if (kind === null) return undefined;
  if (claimId === null || policyNumber === null || holderName === null || stage === null || claimStatus === null) throw new Error("A task row without its claim.");
  const { conditionId, conditionTitle, conditionStatus, conditionVersion, conditionBlocking } = row;
  let condition: Task["condition"] = null;
  if (kind === "condition") {
    if (conditionId === null || conditionTitle === null || conditionStatus === null || conditionVersion === null || conditionBlocking === null) {
      throw new Error("A condition task without its condition.");
    }
    condition = { id: conditionId, title: conditionTitle, status: conditionStatus, version: conditionVersion, blocking: conditionBlocking };
  }
  return { kind, dueOn: row.dueOn, overdue: row.overdue, claimId, policyNumber, holderName, stage, claimStatus, ownerId: row.ownerId, owner: row.owner, condition };
}

/** The tasks, read from the claims and conditions in the database on every call. Nothing is written. */
export function createTaskStore(query: Query): TaskStore {
  return {
    async list(organisationId, personId, kinds, reviewer, reviewerRoles, show, after, limit, today) {
      const gets = TASK_KINDS.map((kind) => kinds.includes(kind));
      const values = [
        organisationId,
        personId,
        ...gets,
        today,
        show,
        after?.due ?? null,
        after?.rank ?? null,
        after?.claimId ?? null,
        after?.conditionId ?? null,
        limit,
        reviewer,
        reviewerRoles,
      ];
      const { rows } = await query(TASKS, values);
      const read = rows.map((row) => taskRow.parse(row));
      const first = read[0];
      if (first === undefined) throw new Error("The tasks gave no counts.");
      const counts = {
        all: first.count_all,
        overdue: first.count_overdue,
        condition: first.count_condition,
        deadline: first.count_deadline,
        unassigned: first.count_unassigned,
        review: first.count_review,
      };
      const tasks = read.map(taskOf).filter((task) => task !== undefined);
      return { counts, tasks };
    },
  };
}
