import { z } from "zod";
import { apiError, type ErrorAnswer } from "./errors.js";
import type { Query } from "./fill-database.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";

export const CLAIM_STATUSES = ["open", "in review", "approved", "rejected"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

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
};

export type ClaimPage = { data: Claim[]; nextCursor: string | null };

/** Where a page starts: after the claim with this day and id, under the same status filter. */
export type Cursor = { reportedOn: string; id: number; status: ClaimStatus | null };

export type NewClaim = { policyNumber: string; description: string; amountCents: number };

export const DEFAULT_LIMIT = 20;

/** The message for each input that can be wrong, so the web app can show it next to that input. */
const FIELD_MESSAGES: Record<string, string> = {
  status: "Choose one of: open, in review, approved, rejected.",
  cursor: "This page link is not valid. Start again from the first page.",
  limit: "Ask for 1 to 50 claims at a time.",
  policyNumber: "Enter a policy number of up to 40 characters.",
  description: "Describe what happened in 1 to 2,000 characters.",
  amountCents: "Enter an amount from $0.01 to $1,000,000.",
};

const badInput = (field: string | undefined): ErrorAnswer =>
  apiError("bad_request", field === undefined ? {} : { field, message: FIELD_MESSAGES[field] ?? "This value is not valid." });

/** The first input that Zod refused, when it is a named one. */
function firstField(error: z.ZodError): string | undefined {
  const [name] = error.issues[0]?.path ?? [];
  return typeof name === "string" ? name : undefined;
}

const listQuery = z.object({
  status: z.enum(CLAIM_STATUSES).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d?$/)
    .transform(Number)
    .pipe(z.number().max(50))
    .optional(),
});

const newClaim = z.object({
  policyNumber: z.string().trim().min(1).max(40),
  description: z.string().trim().min(1).max(2_000),
  amountCents: z.int().min(1).max(100_000_000),
});

const cursorShape = z.object({
  r: z.iso.date(),
  i: z.int().min(1).max(LARGEST_ID),
  s: z.enum(CLAIM_STATUSES).nullable(),
});

/** The cursor as opaque text for the address. */
export function encodeCursor({ reportedOn, id, status }: Cursor): string {
  return Buffer.from(JSON.stringify({ r: reportedOn, i: id, s: status })).toString("base64url");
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
  return parsed.success ? { reportedOn: parsed.data.r, id: parsed.data.i, status: parsed.data.s } : undefined;
}

export type ListRequest = { status: ClaimStatus | null; after: Cursor | undefined; limit: number };

/** The query string of a list, checked. A cursor made under another status filter is refused. */
export function readListQuery(query: unknown): { ok: true; request: ListRequest } | { ok: false; answer: ErrorAnswer } {
  const parsed = listQuery.safeParse(query);
  if (!parsed.success) return { ok: false, answer: badInput(firstField(parsed.error)) };
  const status = parsed.data.status ?? null;
  const after = parsed.data.cursor === undefined ? undefined : decodeCursor(parsed.data.cursor);
  if (parsed.data.cursor !== undefined && (after === undefined || after.status !== status)) return { ok: false, answer: badInput("cursor") };
  return { ok: true, request: { status, after, limit: parsed.data.limit ?? DEFAULT_LIMIT } };
}

/** The body of a new claim, checked. Text is trimmed. */
export function readNewClaim(body: unknown): { ok: true; claim: NewClaim } | { ok: false; answer: ErrorAnswer } {
  const parsed = newClaim.safeParse(body);
  return parsed.success ? { ok: true, claim: parsed.data } : { ok: false, answer: badInput(firstField(parsed.error)) };
}

export type ClaimStore = {
  /** Up to `limit` claims of one organisation, newest first, after the cursor. */
  list(organisationId: number, request: ListRequest): Promise<Claim[]>;
  find(organisationId: number, claimId: number): Promise<Claim | undefined>;
  /** Stores the claim on the organisation's policy with that number. Nothing when it has no such policy. */
  file(organisationId: number, claim: NewClaim, reportedOn: string): Promise<Claim | undefined>;
};

/** The columns of a claim, from a claims row under this name joined with its policy. */
const columns = (claims: string) => `
  ${claims}.id,
  policies.policy_number AS "policyNumber",
  policies.product,
  policies.holder_name AS "holderName",
  ${claims}.description,
  ${claims}.status,
  ${claims}.amount_cents AS "amountCents",
  ${claims}.reported_on::text AS "reportedOn",
  ${claims}.channel,
  ${claims}.decided_on::text AS "decidedOn"
`;

const withPolicy = (claims: string) => `JOIN policies ON policies.tenant_id = ${claims}.tenant_id AND policies.id = ${claims}.policy_id`;

const LIST = `
  SELECT ${columns("claims")}
  FROM claims
  ${withPolicy("claims")}
  WHERE claims.tenant_id = $1
    AND ($2::text IS NULL OR claims.status = $2::text)
    AND ($3::date IS NULL OR (claims.reported_on, claims.id) < ($3::date, $4::int))
  ORDER BY claims.reported_on DESC, claims.id DESC
  LIMIT $5
`;

const FIND = `
  SELECT ${columns("claims")}
  FROM claims
  ${withPolicy("claims")}
  WHERE claims.tenant_id = $1 AND claims.id = $2
`;

// The policy is looked up inside the organisation, so a claim can only ever join a policy of its own tenant.
const FILE = `
  WITH filed AS (
    INSERT INTO claims (tenant_id, policy_id, status, description, amount_cents, reported_on, channel)
    SELECT policies.tenant_id, policies.id, 'open', $3::text, $4::int, $5::date, 'web'
    FROM policies
    WHERE policies.tenant_id = $1 AND policies.policy_number = $2
    RETURNING *
  )
  SELECT ${columns("filed")}
  FROM filed
  ${withPolicy("filed")}
`;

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
});

const readRows = (rows: unknown[]): Claim[] => rows.map((row) => claimRow.parse(row));

export function createClaimStore(query: Query): ClaimStore {
  return {
    async list(organisationId, { status, after, limit }) {
      const { rows } = await query(LIST, [organisationId, status, after?.reportedOn ?? null, after?.id ?? null, limit]);
      return readRows(rows);
    },
    async find(organisationId, claimId) {
      const { rows } = await query(FIND, [organisationId, claimId]);
      return readRows(rows)[0];
    },
    async file(organisationId, { policyNumber, description, amountCents }, reportedOn) {
      const { rows } = await query(FILE, [organisationId, policyNumber, description, amountCents, reportedOn]);
      return readRows(rows)[0];
    },
  };
}

export type ClaimParts = { find: FindOrganisation; store: ClaimStore };

export type Answer<T> = { status: 200 | 201; body: T } | ErrorAnswer;

/** One page of the organisation's claims. One more row than asked for tells whether another page follows. */
export async function answerClaimList(email: string, organisationId: unknown, query: unknown, { find, store }: ClaimParts): Promise<Answer<ClaimPage>> {
  const checked = await checkOrganisation(email, organisationId, find);
  if (!checked.ok) return checked.answer;
  const read = readListQuery(query);
  if (!read.ok) return read.answer;
  const { request } = read;
  const rows = await store.list(checked.id, { ...request, limit: request.limit + 1 });
  const data = rows.slice(0, request.limit);
  const last = data.at(-1);
  const nextCursor = rows.length > request.limit && last ? encodeCursor({ reportedOn: last.reportedOn, id: last.id, status: request.status }) : null;
  return { status: 200, body: { data, nextCursor } };
}

/** One claim of the organisation. A claim of another organisation is as unknown as one that does not exist. */
export async function answerClaim(email: string, organisationId: unknown, claimId: unknown, { find, store }: ClaimParts): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find);
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const claim = id === undefined ? undefined : await store.find(checked.id, id);
  return claim === undefined ? apiError("not_found") : { status: 200, body: claim };
}

/** Files a new claim, open and reported on the web today. */
export async function answerFiling(
  email: string,
  organisationId: unknown,
  body: unknown,
  { find, store }: ClaimParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find);
  if (!checked.ok) return checked.answer;
  const read = readNewClaim(body);
  if (!read.ok) return read.answer;
  const today = now().toISOString().slice(0, 10);
  const claim = await store.file(checked.id, read.claim, today);
  return claim === undefined ? apiError("unknown_policy", { field: "policyNumber" }) : { status: 201, body: claim };
}
