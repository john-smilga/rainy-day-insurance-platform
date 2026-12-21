import { z } from "zod";
import { audited, type AuditActor, auditedWrite } from "./audit.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { currentRequestId } from "./log.js";
import { originalError } from "./migrations.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { ROLES, type Role } from "./roles.js";
import { type Stage, type StageMove, STAGES } from "./stages.js";

export const CLAIM_STATUSES = ["open", "in review", "approved", "rejected"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** What caused the loss. One list for every product. */
export const CAUSES = [
  "storm",
  "flood",
  "water_leak",
  "fire",
  "theft",
  "collision",
  "accidental_damage",
  "illness_or_injury",
  "travel_disruption",
  "lost_luggage",
  "other",
] as const;
export type Cause = (typeof CAUSES)[number];

/** The earliest day of a loss this API takes. */
export const EARLIEST_INCIDENT = "2000-01-01";

/** The longest place of a loss, in code points. */
export const PLACE_LIMIT = 200;

/** A claim as the API gives it, with the policy it belongs to. */
export type Claim = {
  id: number;
  policyNumber: string;
  product: string;
  holderName: string;
  description: string;
  status: ClaimStatus;
  amountCents: number;
  reportedOn: string;
  channel: string;
  decidedOn: string | null;
  /** The name of the person who decided, or nothing while undecided and for claims decided before people could sign in. */
  decidedBy: string | null;
  decisionNote: string | null;
  /** The name of the person who filed it, or nothing for claims filed before the filer was recorded. */
  filedBy: string | null;
  /** The id of the person who filed it, so the web app can tell a person's own claims. */
  filedById: number | null;
  /** The name of the person who owns it now, or nothing while unassigned. */
  owner: string | null;
  /** The id of the person who owns it now, or nothing while unassigned. */
  ownerId: number | null;
  /**
   * The name of the person who made the latest change of owner, or nothing when the owner never changed or that change
   * names nobody, as one written without saying who made it.
   */
  assignedBy: string | null;
  /** The day of the latest change of owner in UTC, or nothing when the owner never changed. */
  assignedOn: string | null;
  /** The day of the loss, or nothing for a claim filed before it was recorded. */
  incidentOn: string | null;
  /** Where the loss happened, as typed, or nothing for a claim filed before it was recorded. */
  incidentPlace: string | null;
  /** What caused the loss, one of `CAUSES` when this API wrote it, or nothing for a claim filed before it was recorded. */
  cause: string | null;
  /** Counts the changes of the three facts above; an edit or a decision names the one the person saw. */
  detailsVersion: number;
  /** What the policy pays at most for one claim, or nothing for a policy without cover recorded. */
  coverLimitCents: number | null;
  /** What the holder pays first, or nothing for a policy without cover recorded. */
  deductibleCents: number | null;
  /** The day by which the claim should have an owner, set when it was filed. */
  assignBy: string | null;
  /** The day by which the claim should be decided, set when it was filed. */
  decideBy: string | null;
  /** Where the claim is in its handling, one of `STAGES` when this API wrote it, apart from its decision status. */
  stage: string;
  /**
   * How many of its blocking conditions are open or received. While there are any, the claim cannot be approved. It also
   * tells a client that this API has conditions.
   */
  openBlockingConditions: number;
};

/** Only the claims the signed-in person owns, or only those nobody owns. */
export const OWNER_FILTERS = ["mine", "unassigned"] as const;
export type OwnerFilter = (typeof OWNER_FILTERS)[number];

/**
 * A page of claims, with the owner and stage filters it applied, so a client can tell an API that knows none.
 * `incidentDetails` tells a client that this API files claims with their incident facts at its own address.
 */
export type ClaimPage = { data: Claim[]; nextCursor: string | null; owner: OwnerFilter | null; stage: Stage | null; incidentDetails: true };

/** Where a page starts: after the claim with this day and id, under the same status, owner and stage filters. */
export type Cursor = { reportedOn: string; id: number; status: ClaimStatus | null; owner: OwnerFilter | null; stage: Stage | null };

/** The incident facts of a filing. */
export type Incident = { incidentOn: string; incidentPlace: string; cause: Cause };

export type NewClaim = { policyNumber: string; description: string; amountCents: number; incident?: Incident };

/** What a decision makes of a claim. `detailsVersion`, when given, is the version of the incident facts the person saw. */
export type DecidedStatus = "approved" | "rejected";
export type Decision = { status: DecidedStatus; note: string | null; detailsVersion: number | null };

/** A change of the incident facts: only those that are sent. */
export type DetailsChange = { incidentOn?: string; incidentPlace?: string; cause?: Cause };

/** The statuses a claim can still be decided, or changed, from. */
export const UNDECIDED: readonly ClaimStatus[] = ["open", "in review"];

export const NOTE_LIMIT = 1_000;

export const DEFAULT_LIMIT = 20;

/** The message for each input that can be wrong, so the web app can show it next to that input. */
const FIELD_MESSAGES: Record<string, string> = {
  status: "Choose one of: open, in review, approved, rejected.",
  cursor: "This page link is not valid. Start again from the first page.",
  limit: "Ask for 1 to 50 claims at a time.",
  policyNumber: "Enter a policy number of up to 40 characters.",
  description: "Describe what happened in 1 to 2,000 characters.",
  amountCents: "Enter an amount from $0.01 to $1,000,000.",
  note: "Keep the note to 1,000 characters.",
  owner: "Choose mine or unassigned.",
  stage: "Choose one of the stages.",
  incidentOn: "Enter the day it happened, not after today.",
  incidentPlace: "Say where it happened in 1 to 200 characters.",
  cause: "Choose a cause from the list.",
  detailsVersion: "Reload the claim and try again.",
};

/** PostgreSQL cannot keep a null character in text, so it is refused here instead of failing in the database. */
export const NULL_CHARACTER = "Remove the null character from this text.";
export const withoutNull = (text: string) => !text.includes("\u0000");

export const badInput = (field: string | undefined, message?: string): ErrorAnswer =>
  apiError("bad_request", field === undefined ? {} : { field, message: message ?? FIELD_MESSAGES[field] ?? "This value is not valid." });

/** The answer for what Zod refused: the first named input, with its own message unless the text held a null character. */
export const refusal = (error: z.ZodError, fallback?: string): ErrorAnswer => {
  const issue = error.issues[0];
  return badInput(firstField(error) ?? fallback, issue?.message === NULL_CHARACTER ? NULL_CHARACTER : undefined);
};

/** The first input that Zod refused, when it is a named one. */
function firstField(error: z.ZodError): string | undefined {
  const [name] = error.issues[0]?.path ?? [];
  return typeof name === "string" ? name : undefined;
}

/** How many rows a page holds, from the query string: 1 to 50. */
export const limitParam = z
  .string()
  .regex(/^[1-9]\d?$/)
  .transform(Number)
  .pipe(z.number().max(50));

const listQuery = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  owner: z.enum(OWNER_FILTERS).optional(),
  stage: z.enum(STAGES).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: limitParam.optional(),
});

const newClaim = z.object({
  policyNumber: z.string().trim().min(1).max(40).refine(withoutNull, NULL_CHARACTER),
  description: z.string().trim().min(1).max(2_000).refine(withoutNull, NULL_CHARACTER),
  amountCents: z.int().min(1).max(100_000_000),
});

/**
 * The checks of the three incident facts, the same for a filing and an edit. Whether the day is after today, or after
 * the report day, is checked where that day is known. The place is counted in code points, as PostgreSQL's char_length
 * does. Null is never a fact: a recorded fact can be corrected, not erased.
 */
export const incidentFields = {
  incidentOn: z.iso.date().refine((day) => day >= EARLIEST_INCIDENT),
  incidentPlace: z
    .string()
    .trim()
    .refine((place) => {
      const length = [...place].length;
      return length >= 1 && length <= PLACE_LIMIT;
    })
    .refine(withoutNull, NULL_CHARACTER),
  cause: z.enum(CAUSES),
};

const incidentClaim = newClaim.extend(incidentFields);

// Strict, so a field of another name, such as a misspelt note, is refused rather than dropped without a word.
// Counted in code points, as PostgreSQL's char_length does, so an emoji is one character.
const decisionBody = z.strictObject({
  note: z
    .string()
    .trim()
    .refine((note) => [...note].length <= NOTE_LIMIT)
    .refine(withoutNull, NULL_CHARACTER)
    .optional(),
  // The version of the incident facts the person saw. Missing from a web app that knows none, which is then not checked.
  detailsVersion: z.int().min(1).max(LARGEST_ID).optional(),
});

const cursorShape = z.object({
  r: z.iso.date(),
  i: z.int().min(1).max(LARGEST_ID),
  s: z.enum(CLAIM_STATUSES).nullable(),
  // Missing in a cursor of an API that had no owner filter, which counts as none.
  o: z.enum(OWNER_FILTERS).nullable().optional(),
  // Missing in a cursor of an API that had no stage filter, which counts as none.
  g: z.enum(STAGES).nullable().optional(),
});

/** The cursor as opaque text for the address. */
export function encodeCursor({ reportedOn, id, status, owner, stage }: Cursor): string {
  return Buffer.from(JSON.stringify({ r: reportedOn, i: id, s: status, o: owner, g: stage })).toString("base64url");
}

/** The cursor in this text, or nothing when it is not one this API made. */
export function decodeCursor(text: string): Cursor | undefined {
  if (!/^[\w-]+$/.test(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = cursorShape.safeParse(value);
  if (!parsed.success) return undefined;
  const { r, i, s, o, g } = parsed.data;
  return { reportedOn: r, id: i, status: s, owner: o ?? null, stage: g ?? null };
}

export type ListRequest = { status: ClaimStatus | null; owner: OwnerFilter | null; stage: Stage | null; after: Cursor | undefined; limit: number };

/** The query string of a list, checked. A cursor made under another status, owner or stage filter is refused. */
export function readListQuery(query: unknown): { ok: true; request: ListRequest } | { ok: false; answer: ErrorAnswer } {
  const parsed = listQuery.safeParse(query);
  if (!parsed.success) return { ok: false, answer: badInput(firstField(parsed.error)) };
  const status = parsed.data.status ?? null;
  const owner = parsed.data.owner ?? null;
  const stage = parsed.data.stage ?? null;
  const after = parsed.data.cursor === undefined ? undefined : decodeCursor(parsed.data.cursor);
  const otherFilters = after !== undefined && (after.status !== status || after.owner !== owner || after.stage !== stage);
  if (parsed.data.cursor !== undefined && (after === undefined || otherFilters)) return { ok: false, answer: badInput("cursor") };
  return { ok: true, request: { status, owner, stage, after, limit: parsed.data.limit ?? DEFAULT_LIMIT } };
}

/** The body of a new claim, checked. Text is trimmed. */
export function readNewClaim(body: unknown): { ok: true; claim: NewClaim } | { ok: false; answer: ErrorAnswer } {
  const parsed = newClaim.safeParse(body);
  return parsed.success ? { ok: true, claim: parsed.data } : { ok: false, answer: refusal(parsed.error) };
}

/** The body of a filing with incident facts, checked. Text is trimmed. The day of the loss cannot be after today. */
export function readIncidentClaim(body: unknown, today: string): { ok: true; claim: NewClaim } | { ok: false; answer: ErrorAnswer } {
  const parsed = incidentClaim.safeParse(body);
  if (!parsed.success) return { ok: false, answer: refusal(parsed.error) };
  const { policyNumber, description, amountCents, incidentOn, incidentPlace, cause } = parsed.data;
  if (incidentOn > today) return { ok: false, answer: badInput("incidentOn") };
  return { ok: true, claim: { policyNumber, description, amountCents, incident: { incidentOn, incidentPlace, cause } } };
}

/**
 * The body of a decision, checked. A missing body or note, or one of only spaces, is no note. Without a version, the
 * incident facts are not checked.
 */
export function readDecision(body: unknown): { ok: true; note: string | null; detailsVersion: number | null } | { ok: false; answer: ErrorAnswer } {
  const parsed = decisionBody.safeParse(body ?? {});
  if (!parsed.success) {
    const unknownField = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    return { ok: false, answer: unknownField ? badInput(undefined) : refusal(parsed.error, "note") };
  }
  return { ok: true, note: parsed.data.note || null, detailsVersion: parsed.data.detailsVersion ?? null };
}

/** A person who may own claims. */
export type Owner = { id: number; name: string; role: Role };

/** A change of owner: the new owner, or nobody, and the owner the person saw, or nobody. */
export type Assignment = { ownerId: number | null; currentOwnerId: number | null };

export type ClaimStore = {
  /** Up to `limit` claims of one organisation, newest first, after the cursor. "mine" means owned by `personId`. */
  list(organisationId: number, request: ListRequest, personId: number): Promise<Claim[]>;
  find(organisationId: number, claimId: number): Promise<Claim | undefined>;
  /**
   * Stores the claim on the organisation's policy with that number, filed by the person of the organisation with this
   * email. Nothing when it has no such policy or no such person. `actor` is who the history names.
   */
  file(organisationId: number, claim: NewClaim, reportedOn: string, filerEmail: string, actor: AuditActor): Promise<Claim | undefined>;
  /**
   * Decides an undecided claim of the organisation, by the person of the organisation with this email. Nothing when no
   * claim changed: it is not there, it was already decided, the person filed it, it is an approval while a blocking
   * condition is open or received, or there is no such person.
   */
  decide(organisationId: number, claimId: number, decision: Decision, deciderEmail: string, decidedOn: string, actor: AuditActor): Promise<Claim | undefined>;
  /**
   * Changes the incident facts of an undecided claim of the organisation whose version is still `version`, by the
   * person of the organisation with this email, when their role is one of these. Nothing when no claim changed: it is
   * not there, it was decided, its version moved, the day would be after the report day, nothing differs, or there is
   * no such person.
   */
  editDetails(
    organisationId: number,
    claimId: number,
    change: DetailsChange,
    version: number,
    editorEmail: string,
    roles: readonly Role[],
    actor: AuditActor,
  ): Promise<Claim | undefined>;
  /** The people of the organisation with one of these roles, in id order. */
  owners(organisationId: number, roles: readonly Role[]): Promise<Owner[]>;
  /** That one person, only inside the organisation and only with one of these roles. */
  findOwner(organisationId: number, personId: number, roles: readonly Role[]): Promise<Owner | undefined>;
  /**
   * Makes the person of the organisation with this email, when their role is one of these, the owner of a claim nobody
   * owns, and records the change. Nothing when no claim changed.
   */
  take(organisationId: number, claimId: number, takerEmail: string, roles: readonly Role[], actor: AuditActor): Promise<Claim | undefined>;
  /**
   * Gives a claim of the organisation whose owner is still `currentOwnerId` to `ownerId`, a person of the organisation
   * with one of these roles, or to nobody, by the person with this email, and records the change. Nothing when no claim
   * changed.
   */
  assign(
    organisationId: number,
    claimId: number,
    assignment: Assignment,
    assignerEmail: string,
    roles: readonly Role[],
    actor: AuditActor,
  ): Promise<Claim | undefined>;
  /**
   * Moves a claim of the organisation whose stage is still `move.from` to `move.to`, while its status is the one the move
   * needs, if any, by the person of the organisation with this email when their role is one of these. Nothing when no
   * claim changed.
   */
  moveStage(organisationId: number, claimId: number, move: StageMove, moverEmail: string, roles: readonly Role[], actor: AuditActor): Promise<Claim | undefined>;
};

/**
 * The columns of a claim, from a claims row under this name joined with its policy and its people, and the latest
 * change of its owner under the name `latest`.
 */
const columns = (claims: string, latest = "latest") => `
  ${claims}.id,
  policies.policy_number AS "policyNumber",
  policies.product,
  policies.holder_name AS "holderName",
  ${claims}.description,
  ${claims}.status,
  ${claims}.amount_cents AS "amountCents",
  ${claims}.reported_on::text AS "reportedOn",
  ${claims}.channel,
  ${claims}.decided_on::text AS "decidedOn",
  deciders.name AS "decidedBy",
  ${claims}.decision_note AS "decisionNote",
  filers.name AS "filedBy",
  ${claims}.filed_by AS "filedById",
  owners.name AS "owner",
  ${claims}.owner_id AS "ownerId",
  ${latest}.assigned_by_name AS "assignedBy",
  ${latest}.assigned_on AS "assignedOn",
  ${claims}.incident_on::text AS "incidentOn",
  ${claims}.incident_place AS "incidentPlace",
  ${claims}.cause,
  ${claims}.details_version AS "detailsVersion",
  policies.cover_limit_cents AS "coverLimitCents",
  policies.deductible_cents AS "deductibleCents",
  ${claims}.assign_by::text AS "assignBy",
  ${claims}.decide_by::text AS "decideBy",
  ${claims}.stage,
  (
    SELECT count(*)::int FROM claim_conditions AS blocking
    WHERE blocking.tenant_id = ${claims}.tenant_id AND blocking.claim_id = ${claims}.id AND blocking.blocking AND blocking.status IN ('open', 'received')
  ) AS "openBlockingConditions"
`;

/**
 * The policy of a claims row under this name, the person who decided it, if anyone did, the person who filed it and the
 * person who owns it, each inside the claim's tenant.
 */
const withPeople = (claims: string) => `
  JOIN policies ON policies.tenant_id = ${claims}.tenant_id AND policies.id = ${claims}.policy_id
  LEFT JOIN people AS deciders ON deciders.tenant_id = ${claims}.tenant_id AND deciders.id = ${claims}.decided_by
  LEFT JOIN people AS filers ON filers.tenant_id = ${claims}.tenant_id AND filers.id = ${claims}.filed_by
  LEFT JOIN people AS owners ON owners.tenant_id = ${claims}.tenant_id AND owners.id = ${claims}.owner_id
`;

/**
 * What `withPeople` joins, and the latest change of the claim's owner with who made it, as `latest`. The change comes
 * from the audit log, which the database writes for every change; the highest id of a claim is its latest change. Who
 * made it is nobody for a change that names no person. `claim_assignments` is still written, so an earlier API that
 * reads it still finds every change.
 */
const withPolicy = (claims: string) => `
  ${withPeople(claims)}
  LEFT JOIN LATERAL (
    SELECT assigners.name AS assigned_by_name, (audit_log.occurred_at AT TIME ZONE 'UTC')::date::text AS assigned_on
    FROM audit_log
    LEFT JOIN people AS assigners ON assigners.tenant_id = audit_log.tenant_id AND assigners.id = audit_log.actor_id
    WHERE audit_log.tenant_id = ${claims}.tenant_id AND audit_log.claim_id = ${claims}.id AND audit_log.action = 'claim.owner_changed'
    ORDER BY audit_log.id DESC
    LIMIT 1
  ) AS latest ON true
`;

/**
 * The change of owner a statement just made, as `recorded`: the name of who made it, from the update itself, and the
 * day of the transaction, which is the moment the trigger and `claim_assignments` keep. The row the trigger writes in
 * the same statement is not seen by the lateral join of `withPolicy`, so the answer of a change takes it from here.
 */
const withRecorded = (claims: string) => `
  ${withPeople(claims)}
  CROSS JOIN LATERAL (
    SELECT ${claims}.changed_by_name AS assigned_by_name, (now() AT TIME ZONE 'UTC')::date::text AS assigned_on
  ) AS recorded
`;

const LIST = `
  SELECT ${columns("claims")}
  FROM claims
  ${withPolicy("claims")}
  WHERE claims.tenant_id = $1
    AND ($2::text IS NULL OR claims.status = $2::text)
    AND ($3::date IS NULL OR (claims.reported_on, claims.id) < ($3::date, $4::int))
    AND ($6::text IS NULL OR ($6::text = 'mine' AND claims.owner_id = $7::int) OR ($6::text = 'unassigned' AND claims.owner_id IS NULL))
    AND ($8::text IS NULL OR claims.stage = $8::text)
  ORDER BY claims.reported_on DESC, claims.id DESC
  LIMIT $5
`;

const FIND = `
  SELECT ${columns("claims")}
  FROM claims
  ${withPolicy("claims")}
  WHERE claims.tenant_id = $1 AND claims.id = $2
`;

// The policy and the person who files are looked up inside the organisation, so a claim can only ever join a policy and
// a filer of its own tenant. The deadlines and the version are the database's.
const FILE = `
  WITH filed AS (
    INSERT INTO claims (tenant_id, policy_id, status, description, amount_cents, reported_on, channel, filed_by, incident_on, incident_place, cause)
    SELECT policies.tenant_id, policies.id, 'open', $3::text, $4::int, $5::date, 'web', people.id, $7::date, $8::text, $9::text
    FROM policies
    JOIN people ON people.tenant_id = policies.tenant_id AND people.email = $6
    WHERE policies.tenant_id = $1 AND policies.policy_number = $2
    RETURNING *
  )
  SELECT ${columns("filed")}
  FROM filed
  ${withPolicy("filed")}
`;

// One statement, so of two people deciding at once only the first changes the row: the second waits for its lock, then
// finds the claim decided. The person is looked up inside the organisation, so only someone of its own can decide, and
// the statement itself keeps a person from deciding a claim they filed. A claim with no known filer can be decided. With
// a version, only while the incident facts are still the ones the person saw. No approval while a blocking condition of
// the claim is open or received; the trigger of 0013_claim_conditions.sql holds that for every writer, and also refuses
// an approval when such a condition was committed while this statement waited for the claim's lock.
const DECIDE = `
  WITH decided AS (
    UPDATE claims
    SET status = $3::text, decision_note = $4::text, decided_on = $5::date, decided_by = people.id
    FROM people
    WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.status IN ('open', 'in review')
      AND ($7::int IS NULL OR claims.details_version = $7::int)
      AND people.tenant_id = $1 AND people.email = $6
      AND claims.filed_by IS DISTINCT FROM people.id
      AND ($3::text <> 'approved' OR NOT EXISTS (
        SELECT 1 FROM claim_conditions AS blocking
        WHERE blocking.tenant_id = $1 AND blocking.claim_id = $2 AND blocking.blocking AND blocking.status IN ('open', 'received')
      ))
    RETURNING claims.*
  )
  SELECT ${columns("decided")}
  FROM decided
  ${withPolicy("decided")}
`;

// One statement: the claim, the person who edits and their role are all looked up inside the organisation. Only an
// undecided claim whose version is still the one the person saw changes, and only when a fact really differs, so of two
// edits at once only the first does: the second waits for its lock, then finds a new version. The trigger of the
// database moves the version and the history records the change; this statement writes neither.
const EDIT_DETAILS = `
  UPDATE claims
  SET incident_on = coalesce($4::date, claims.incident_on), incident_place = coalesce($5::text, claims.incident_place), cause = coalesce($6::text, claims.cause)
  FROM people AS editors
  WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.details_version = $3 AND claims.status IN ('open', 'in review')
    AND (coalesce($4::date, claims.incident_on) IS NULL OR coalesce($4::date, claims.incident_on) <= claims.reported_on)
    AND (coalesce($4::date, claims.incident_on), coalesce($5::text, claims.incident_place), coalesce($6::text, claims.cause))
      IS DISTINCT FROM (claims.incident_on, claims.incident_place, claims.cause)
    AND editors.tenant_id = $1 AND editors.email = $7 AND editors.role = ANY($8::text[])
  RETURNING claims.id
`;

const OWNERS = `
  SELECT id, name, role
  FROM people
  WHERE tenant_id = $1 AND role = ANY($2::text[])
  ORDER BY id
`;

const FIND_OWNER = `
  SELECT id, name, role
  FROM people
  WHERE tenant_id = $1 AND id = $2 AND role = ANY($3::text[])
`;

// One statement: the claim, the person who takes it and their role are all looked up inside the organisation, and the
// change is recorded with it. Only a claim nobody owns changes, so of two people taking it at once only the first
// does: the second waits for its lock, then finds it owned.
const TAKE = `
  WITH taken AS (
    UPDATE claims
    SET owner_id = takers.id
    FROM people AS takers
    WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.owner_id IS NULL
      AND takers.tenant_id = $1 AND takers.email = $3 AND takers.role = ANY($4::text[])
    RETURNING claims.*, takers.id AS changed_by, takers.name AS changed_by_name
  ),
  inserted AS (
    INSERT INTO claim_assignments (tenant_id, claim_id, previous_owner_id, owner_id, assigned_by)
    SELECT tenant_id, id, NULL, owner_id, changed_by FROM taken
  )
  SELECT ${columns("taken", "recorded")}
  FROM taken
  ${withRecorded("taken")}
`;

// One statement: the claim, the person who assigns and the new owner with their role are all looked up inside the
// organisation, and the change is recorded with it. Only a claim whose owner is still the one the person saw changes,
// so of two changes at once only the first does, and a change made from a stale page never overwrites another.
const ASSIGN = `
  WITH assigned AS (
    UPDATE claims
    SET owner_id = $3::int
    FROM people AS assigners
    WHERE claims.tenant_id = $1 AND claims.id = $2
      AND claims.owner_id IS NOT DISTINCT FROM $4::int
      AND $3::int IS DISTINCT FROM $4::int
      AND assigners.tenant_id = $1 AND assigners.email = $5
      AND ($3::int IS NULL OR EXISTS (SELECT 1 FROM people AS owners WHERE owners.tenant_id = $1 AND owners.id = $3::int AND owners.role = ANY($6::text[])))
    RETURNING claims.*, assigners.id AS changed_by, assigners.name AS changed_by_name
  ),
  inserted AS (
    INSERT INTO claim_assignments (tenant_id, claim_id, previous_owner_id, owner_id, assigned_by)
    SELECT tenant_id, id, $4::int, owner_id, changed_by FROM assigned
  )
  SELECT ${columns("assigned", "recorded")}
  FROM assigned
  ${withRecorded("assigned")}
`;

// One statement: the claim, the person who moves it and their role are all looked up inside the organisation. Only a
// claim whose stage is still the one the person saw, and whose status is the one the move needs, changes, so of two
// moves at once only the first does: the second waits for its lock, then finds another stage. The trigger of the
// database allows only the listed moves, and the history records the change; this statement writes only the stage.
const MOVE_STAGE = `
  UPDATE claims
  SET stage = $4::text
  FROM people AS movers
  WHERE claims.tenant_id = $1 AND claims.id = $2 AND claims.stage = $3::text
    AND ($5::text IS NULL OR claims.status = $5::text)
    AND movers.tenant_id = $1 AND movers.email = $6 AND movers.role = ANY($7::text[])
  RETURNING claims.id
`;

const ownerRow = z.object({ id: z.int(), name: z.string(), role: z.enum(ROLES) });

const claimRow = z.object({
  id: z.int(),
  policyNumber: z.string(),
  product: z.string(),
  holderName: z.string(),
  description: z.string(),
  status: z.enum(CLAIM_STATUSES),
  amountCents: z.int(),
  reportedOn: z.string(),
  channel: z.string(),
  decidedOn: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decisionNote: z.string().nullable(),
  filedBy: z.string().nullable(),
  filedById: z.int().nullable(),
  owner: z.string().nullable(),
  ownerId: z.int().nullable(),
  assignedBy: z.string().nullable(),
  assignedOn: z.string().nullable(),
  incidentOn: z.string().nullable(),
  incidentPlace: z.string().nullable(),
  // Any text, so a cause written by a newer API never fails a read.
  cause: z.string().nullable(),
  detailsVersion: z.int().min(1),
  coverLimitCents: z.int().nullable(),
  deductibleCents: z.int().nullable(),
  assignBy: z.string().nullable(),
  decideBy: z.string().nullable(),
  // Any text, so a stage written by a newer API never fails a read.
  stage: z.string(),
  openBlockingConditions: z.int().min(0),
});

const readRows = (rows: unknown[]): Claim[] => rows.map((row) => claimRow.parse(row));

/** Whether the error is the database refusing a write on this one rule, such as a guard of the conditions. */
export function isRefusal(error: unknown, constraint: string): boolean {
  const cause = originalError(error);
  if (typeof cause !== "object" || cause === null || !("code" in cause) || !("constraint" in cause)) return false;
  return cause.code === "23514" && cause.constraint === constraint;
}

/**
 * The claims in the database. Every write runs in a transaction of its own, which tells the triggers of the database
 * who writes and in which request; the triggers then write the history. A decision and the read of its answer run in
 * the same transaction, together or not at all. Reads run on `query`.
 */
export function createClaimStore(query: Query, transaction: Transaction, requestId: () => string | undefined = currentRequestId): ClaimStore {
  return {
    async list(organisationId, { status, owner, stage, after, limit }, personId) {
      const { rows } = await query(LIST, [organisationId, status, after?.reportedOn ?? null, after?.id ?? null, limit, owner, personId, stage]);
      return readRows(rows);
    },
    async find(organisationId, claimId) {
      const { rows } = await query(FIND, [organisationId, claimId]);
      return readRows(rows)[0];
    },
    async file(organisationId, { policyNumber, description, amountCents, incident }, reportedOn, filerEmail, actor) {
      const facts = [incident?.incidentOn ?? null, incident?.incidentPlace ?? null, incident?.cause ?? null];
      const values = [organisationId, policyNumber, description, amountCents, reportedOn, filerEmail.trim().toLowerCase(), ...facts];
      const { rows } = await auditedWrite(transaction, actor, requestId(), FILE, values);
      return readRows(rows)[0];
    },
    async decide(organisationId, claimId, { status, note, detailsVersion }, deciderEmail, decidedOn, actor) {
      // One transaction, so a read that fails also undoes the decision, and the error answered is true. The read is a
      // statement of its own: a decision that waited for a change of owner made at the same moment would otherwise
      // answer the new owner with the history as it was before that change, which one statement cannot see.
      try {
        return await audited(transaction, actor, requestId(), async (inside) => {
          const { rows } = await inside(DECIDE, [organisationId, claimId, status, note, decidedOn, deciderEmail.trim().toLowerCase(), detailsVersion]);
          const decided = readRows(rows)[0];
          if (decided === undefined) return undefined;
          const { rows: fresh } = await inside(FIND, [organisationId, claimId]);
          return readRows(fresh)[0] ?? decided;
        });
      } catch (error) {
        // A blocking condition committed while the approval waited for the claim's lock: the trigger refused it, so
        // nothing changed, and the answer says why.
        if (isRefusal(error, "claims_conditions_cleared")) return undefined;
        throw error;
      }
    },
    async editDetails(organisationId, claimId, { incidentOn, incidentPlace, cause }, version, editorEmail, roles, actor) {
      // As a decision: the read is a statement of its own in the same transaction, so an edit that waited for a change of
      // owner answers that change's history too.
      return audited(transaction, actor, requestId(), async (inside) => {
        const values = [organisationId, claimId, version, incidentOn ?? null, incidentPlace ?? null, cause ?? null, editorEmail.trim().toLowerCase(), roles];
        const { rows } = await inside(EDIT_DETAILS, values);
        if (rows.length === 0) return undefined;
        const { rows: fresh } = await inside(FIND, [organisationId, claimId]);
        return readRows(fresh)[0];
      });
    },
    async owners(organisationId, roles) {
      const { rows } = await query(OWNERS, [organisationId, roles]);
      return rows.map((row) => ownerRow.parse(row));
    },
    async findOwner(organisationId, personId, roles) {
      const { rows } = await query(FIND_OWNER, [organisationId, personId, roles]);
      return rows.map((row) => ownerRow.parse(row))[0];
    },
    async take(organisationId, claimId, takerEmail, roles, actor) {
      const { rows } = await auditedWrite(transaction, actor, requestId(), TAKE, [organisationId, claimId, takerEmail.trim().toLowerCase(), roles]);
      return readRows(rows)[0];
    },
    async assign(organisationId, claimId, { ownerId, currentOwnerId }, assignerEmail, roles, actor) {
      const values = [organisationId, claimId, ownerId, currentOwnerId, assignerEmail.trim().toLowerCase(), roles];
      const { rows } = await auditedWrite(transaction, actor, requestId(), ASSIGN, values);
      return readRows(rows)[0];
    },
    async moveStage(organisationId, claimId, { from, to, status }, moverEmail, roles, actor) {
      // As a decision: the read is a statement of its own in the same transaction.
      return audited(transaction, actor, requestId(), async (inside) => {
        const { rows } = await inside(MOVE_STAGE, [organisationId, claimId, from, to, status, moverEmail.trim().toLowerCase(), roles]);
        if (rows.length === 0) return undefined;
        const { rows: fresh } = await inside(FIND, [organisationId, claimId]);
        return readRows(fresh)[0];
      });
    },
  };
}

export type ClaimParts = { find: FindOrganisation; store: ClaimStore };

export type Answer<T> = { status: 200 | 201; body: T } | ErrorAnswer;

/**
 * One page of the organisation's claims. One more row than asked for tells whether another page follows. "mine" is the
 * claims the signed-in person owns, none for a person who cannot own claims.
 */
export async function answerClaimList(email: string, organisationId: unknown, query: unknown, { find, store }: ClaimParts): Promise<Answer<ClaimPage>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const read = readListQuery(query);
  if (!read.ok) return read.answer;
  const { request } = read;
  const rows = await store.list(checked.id, { ...request, limit: request.limit + 1 }, checked.personId);
  const data = rows.slice(0, request.limit);
  const last = data.at(-1);
  const nextCursor =
    rows.length > request.limit && last
      ? encodeCursor({ reportedOn: last.reportedOn, id: last.id, status: request.status, owner: request.owner, stage: request.stage })
      : null;
  return { status: 200, body: { data, nextCursor, owner: request.owner, stage: request.stage, incidentDetails: true } };
}

/** One claim of the organisation. A claim of another organisation is as unknown as one that does not exist. */
export async function answerClaim(email: string, organisationId: unknown, claimId: unknown, { find, store }: ClaimParts): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const claim = id === undefined ? undefined : await store.find(checked.id, id);
  return claim === undefined ? apiError("not_found") : { status: 200, body: claim };
}

/** Files a new claim, open and reported on the web today, by the signed-in person. */
export async function answerFiling(
  email: string,
  organisationId: unknown,
  body: unknown,
  parts: ClaimParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Claim>> {
  return fileWith(email, organisationId, parts, now, () => readNewClaim(body));
}

/** Files a new claim with its incident facts, all three required, as `answerFiling` does. */
export async function answerIncidentFiling(
  email: string,
  organisationId: unknown,
  body: unknown,
  parts: ClaimParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Claim>> {
  return fileWith(email, organisationId, parts, now, (today) => readIncidentClaim(body, today));
}

/** Files with the body as `read` checks it, which may compare with today. */
async function fileWith(
  email: string,
  organisationId: unknown,
  { find, store }: ClaimParts,
  now: () => Date,
  read: (today: string) => { ok: true; claim: NewClaim } | { ok: false; answer: ErrorAnswer },
): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.file");
  if (!checked.ok) return checked.answer;
  const today = now().toISOString().slice(0, 10);
  const filing = read(today);
  if (!filing.ok) return filing.answer;
  const claim = await store.file(checked.id, filing.claim, today, email, { kind: "person", personId: checked.personId });
  if (claim !== undefined) return { status: 201, body: claim };
  // Nothing filed: tell a person removed a moment ago from a policy number the organisation does not have.
  return (await find(email)) === undefined ? apiError("no_organisation") : apiError("unknown_policy", { field: "policyNumber" });
}

/**
 * Approves or rejects a claim of the organisation, today, by the signed-in person, with an optional note. A claim that
 * was already decided cannot be decided again: that answers 409, as does the second of two decisions made at once. An
 * approval while a blocking condition is open or received answers 403 `conditions_open`; a rejection never waits for
 * conditions.
 */
export async function answerDecision(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  status: DecidedStatus,
  body: unknown,
  { find, store }: ClaimParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.decide");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readDecision(body);
  if (!read.ok) return read.answer;
  const today = now().toISOString().slice(0, 10);
  const decision = { status, note: read.note, detailsVersion: read.detailsVersion };
  const decided = await store.decide(checked.id, id, decision, email, today, { kind: "person", personId: checked.personId });
  if (decided !== undefined) return { status: 200, body: decided };
  // Nothing changed: tell a claim that is not there from one that was decided already, one whose incident facts changed
  // since the person saw them, and one the person filed.
  const claim = await store.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (read.detailsVersion !== null && claim.detailsVersion !== read.detailsVersion) return apiError("details_changed");
  if (claim.filedById === checked.personId) return apiError("own_claim");
  if (status === "approved" && claim.openBlockingConditions > 0) return apiError("conditions_open");
  // Still undecided, so the person was not found in the organisation, as when they were removed a moment ago.
  return apiError("no_organisation");
}
