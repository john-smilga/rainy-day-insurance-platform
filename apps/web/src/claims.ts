import { api } from "./api";
import { isStage, type Stage } from "./stages";

export const CLAIM_STATUSES = ["open", "in review", "approved", "rejected"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export interface Claim {
  id: number;
  policyNumber: string;
  product: string;
  holderName: string;
  description: string;
  status: string;
  amountCents: number;
  reportedOn: string;
  channel: string;
  decidedOn: string | null;
  /** Who decided: null for a claim decided before people could sign in. Missing from an older API. */
  decidedBy?: string | null;
  decisionNote?: string | null;
  /** Who filed it: null for a claim filed before filers were recorded. Missing from an older API. */
  filedBy?: string | null;
  /** The id of who filed it, to tell the person's own claims. Missing from an older API. */
  filedById?: number | null;
  /** Who owns it: null while unassigned. Missing from an older API, as are the three below. */
  owner?: string | null;
  ownerId?: number | null;
  /** Who made the latest change of owner, and the day: null when the owner never changed. */
  assignedBy?: string | null;
  assignedOn?: string | null;
  /** The day, place and cause of the loss: null for a claim filed before they were recorded. Missing from an older API, as are the five below. */
  incidentOn?: string | null;
  incidentPlace?: string | null;
  cause?: string | null;
  /** The version of the incident facts, which an edit and a decision name. */
  detailsVersion?: number;
  /** The cover limit and deductible of the policy, in cents: null for a policy without them. */
  coverLimitCents?: number | null;
  deductibleCents?: number | null;
  /** The days by which the claim should have an owner and a decision: null when none was set. */
  assignBy?: string | null;
  decideBy?: string | null;
  /** Where the claim is in its handling, apart from its status. Missing from an older API. */
  stage?: string;
  /** Its blocking conditions that are open or received, which hold up an approval. Missing from an older API. */
  openBlockingConditions?: number;
}

/** Only the claims the signed-in person owns, or only those nobody owns. */
export const OWNER_FILTERS = ["mine", "unassigned"] as const;
export type OwnerFilter = (typeof OWNER_FILTERS)[number];

export interface ClaimPage {
  data: Claim[];
  nextCursor: string | null;
  /** The owner filter the API applied. Missing from an older API, which knows none and lists every claim. */
  owner?: OwnerFilter | null;
  /** The stage filter the API applied. Missing from an older API, which knows none and lists every claim. */
  stage?: Stage | null;
  /** True from an API that files claims with their incident details at their own address. Missing from an older API. */
  incidentDetails?: boolean;
}

/**
 * What a question about claims came to. "not-available" is an API without claims, such as an older one, and also a
 * claim list of an organisation that is not the person's. "not-found" is a claim the API says it does not know.
 */
export type Outcome<T> = { kind: "loaded"; value: T } | { kind: "signed-out" } | { kind: "not-found" } | { kind: "not-available" } | { kind: "failed" };

const TIMEOUT_MS = 8_000;

const isStatus = (value: unknown): value is ClaimStatus => CLAIM_STATUSES.some((status) => status === value);

/** The status filter in the address, such as `?status=in+review`. Anything else means no filter. */
export function statusFromSearch(search: string): ClaimStatus | undefined {
  const status = new URLSearchParams(search).get("status");
  return isStatus(status) ? status : undefined;
}

const isOwnerFilter = (value: unknown): value is OwnerFilter => OWNER_FILTERS.some((owner) => owner === value);

/** The owner filter in the address, such as `?owner=mine`. Anything else means no filter. */
export function ownerFromSearch(search: string): OwnerFilter | undefined {
  const owner = new URLSearchParams(search).get("owner");
  return isOwnerFilter(owner) ? owner : undefined;
}

/** The stage filter in the address, such as `?stage=in_review`. Anything else means no filter. */
export function stageFromSearch(search: string): Stage | undefined {
  const stage = new URLSearchParams(search).get("stage");
  return isStage(stage) ? stage : undefined;
}

/** The address of the list with these filters. */
export function claimsAddress(status: ClaimStatus | undefined, owner?: OwnerFilter, stage?: Stage): string {
  const query = new URLSearchParams();
  if (status !== undefined) query.set("status", status);
  if (owner !== undefined) query.set("owner", owner);
  if (stage !== undefined) query.set("stage", stage);
  return query.size === 0 ? "/claims" : `/claims?${query.toString()}`;
}

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isOptionalText = (value: unknown) => value === undefined || value === null || typeof value === "string";
const isOptionalId = (value: unknown) => value === undefined || value === null || Number.isInteger(value);
const isOptionalVersion = (value: unknown) => value === undefined || (typeof value === "number" && Number.isInteger(value) && value > 0);
const isOptionalCount = (value: unknown) => value === undefined || (typeof value === "number" && Number.isInteger(value) && value >= 0);

export function isClaim(value: unknown): value is Claim {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const texts = ["policyNumber", "product", "holderName", "description", "status", "reportedOn", "channel"];
  const decidedOn = fields.get("decidedOn");
  // An older API has no decision, filer, owner or incident fields, so they may be missing, but never of another type.
  const optional = ["decidedBy", "decisionNote", "filedBy", "owner", "assignedBy", "assignedOn", "incidentOn", "incidentPlace", "cause", "assignBy", "decideBy"].every((name) =>
    isOptionalText(fields.get(name)),
  );
  const ids = ["filedById", "ownerId", "coverLimitCents", "deductibleCents"].every((name) => isOptionalId(fields.get(name)));
  // Missing from an older API; any text from a newer one, which may know more stages.
  const stage = fields.get("stage");
  return (
    Number.isInteger(fields.get("id")) &&
    Number.isInteger(fields.get("amountCents")) &&
    texts.every((name) => typeof fields.get(name) === "string") &&
    (decidedOn === null || typeof decidedOn === "string") &&
    optional &&
    ids &&
    isOptionalVersion(fields.get("detailsVersion")) &&
    isOptionalCount(fields.get("openBlockingConditions")) &&
    (stage === undefined || typeof stage === "string")
  );
}

export function isClaimPage(value: unknown): value is ClaimPage {
  const fields = fieldsOf(value);
  const data = fields?.get("data");
  const nextCursor = fields?.get("nextCursor");
  const owner = fields?.get("owner");
  const incidentDetails = fields?.get("incidentDetails");
  const stage = fields?.get("stage");
  return (
    Array.isArray(data) &&
    data.every(isClaim) &&
    (nextCursor === null || typeof nextCursor === "string") &&
    (owner === undefined || owner === null || isOwnerFilter(owner)) &&
    (stage === undefined || stage === null || isStage(stage)) &&
    (incidentDetails === undefined || typeof incidentDetails === "boolean")
  );
}

/** An error of the API: its code, its message, and which input it is about. */
export type ApiError = { code: string; message: string; field?: string };

export function readApiError(body: unknown): ApiError | undefined {
  const error = fieldsOf(fieldsOf(body)?.get("error"));
  const code = error?.get("code");
  const message = error?.get("message");
  const field = error?.get("field");
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return typeof field === "string" ? { code, message, field } : { code, message };
}

/** The JSON body of an answer, or nothing when it has none. */
export async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** What an answer came to. Only this API's own "not_found" counts as a claim it does not know. */
async function outcomeOf<T>(response: Response, isRight: (body: unknown) => body is T): Promise<Outcome<T>> {
  if (response.status === 401) return { kind: "signed-out" };
  const body = await bodyOf(response);
  if (response.status === 404) return readApiError(body)?.code === "not_found" ? { kind: "not-found" } : { kind: "not-available" };
  if (response.ok && isRight(body)) return { kind: "loaded", value: body };
  return { kind: "failed" };
}

const timed = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
const listAddress = (organisationId: number) => `/api/v1/organisations/${organisationId}/claims`;

export type ListQuery = {
  status?: ClaimStatus | undefined;
  owner?: OwnerFilter | undefined;
  stage?: Stage | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
};

/** One page of the organisation's claims, under the filters, after a cursor. */
export async function loadClaims(
  organisationId: number,
  { status, owner, stage, cursor, limit }: ListQuery,
  signal: AbortSignal,
): Promise<Outcome<ClaimPage>> {
  const query = new URLSearchParams();
  if (status !== undefined) query.set("status", status);
  if (owner !== undefined) query.set("owner", owner);
  if (stage !== undefined) query.set("stage", stage);
  if (cursor !== undefined) query.set("cursor", cursor);
  if (limit !== undefined) query.set("limit", String(limit));
  const search = query.size > 0 ? `?${query.toString()}` : "";
  try {
    return await outcomeOf(await api(`${listAddress(organisationId)}${search}`, { signal: timed(signal) }), isClaimPage);
  } catch {
    return { kind: "failed" };
  }
}

export async function loadClaim(organisationId: number, claimId: number, signal: AbortSignal): Promise<Outcome<Claim>> {
  try {
    return await outcomeOf(await api(`${listAddress(organisationId)}/${claimId}`, { signal: timed(signal) }), isClaim);
  } catch {
    return { kind: "failed" };
  }
}

/** The inputs of the form that an error can be about. Anything else is shown for the whole form. */
export type FormField = "policyNumber" | "description" | "amountCents" | "incidentOn" | "incidentPlace" | "cause";
export type FormErrors = Partial<Record<FormField | "form", string>>;

const FORM_FIELDS: readonly string[] = ["policyNumber", "description", "amountCents", "incidentOn", "incidentPlace", "cause"] satisfies FormField[];
const isFormField = (name: string | undefined): name is FormField => name !== undefined && FORM_FIELDS.includes(name);

/** The API's message next to the input it names, or for the whole form when it names none. */
export function formErrorsFrom(error: ApiError | undefined): FormErrors {
  if (error === undefined) return { form: "The claim could not be filed. Try again later." };
  return isFormField(error.field) ? { [error.field]: error.message } : { form: error.message };
}

/** The incident facts of a filing. */
export type Incident = { incidentOn: string; incidentPlace: string; cause: string };

export type NewClaim = { policyNumber: string; description: string; amountCents: number; incident?: Incident };

/**
 * What filing came to. "unconfirmed" is an answer that never came, or one that is not a clear refusal, such as a server
 * error: the claim may be stored, so the person checks the list before filing again. Only "invalid" refused it.
 * "incident-not-available" is an API that no longer files with incident details, as after a rollback: nothing was
 * filed, and the form keeps what was typed.
 */
export type Filing =
  | { kind: "filed"; claim: Claim }
  | { kind: "invalid"; errors: FormErrors }
  | { kind: "unconfirmed" }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "incident-not-available" };

export const UNCONFIRMED_MESSAGE = "We could not confirm the claim was filed. Check your claims before filing again.";
export const INCIDENT_NOT_AVAILABLE = "Filing with incident details is not available right now. Reload the page and file again.";

/**
 * Sends a new claim. With incident facts it goes to the address that files them, which an older API does not have,
 * so it can never file the claim without them. The facts travel beside the other fields. The API checks every input
 * again and names the first that is wrong.
 */
export async function fileClaim(organisationId: number, claim: NewClaim): Promise<Filing> {
  const { incident, ...fields } = claim;
  let response: Response;
  try {
    response = await api(incident === undefined ? listAddress(organisationId) : `/api/v1/organisations/${organisationId}/claim-filings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(incident === undefined ? fields : { ...fields, ...incident }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have stored the claim all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const body = await bodyOf(response);
  if (response.status === 201) return isClaim(body) ? { kind: "filed", claim: body } : { kind: "unconfirmed" };
  // The probe said this API files with incident details; a 404 now is one that changed since, which filed nothing.
  if (response.status === 404 && incident !== undefined) return { kind: "incident-not-available" };
  const error = readApiError(body);
  if (response.status === 404 && error === undefined) return { kind: "not-available" };
  // Only these are clear refusals. Any other answer, such as a server error or a gateway that gave up waiting, says
  // nothing about whether the claim was stored.
  if (!REFUSALS.has(response.status)) return { kind: "unconfirmed" };
  return { kind: "invalid", errors: formErrorsFrom(error) };
}

const REFUSALS = new Set([400, 403, 404, 422]);

/**
 * What the list shows. "more" is the state of the next page that was asked for. "owner-filter-not-available" and
 * "stage-filter-not-available" are an API that did not apply the filter asked for, such as an older one, which would
 * list every claim instead.
 */
export type ListView =
  | { kind: "loading" }
  | { kind: "shown"; claims: Claim[]; nextCursor: string | null; more: "idle" | "loading" | "failed" }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "owner-filter-not-available" }
  | { kind: "stage-filter-not-available" }
  | { kind: "failed" };

/** The filters of a list: the status, the owner filter sent and the one the address asked for, when it differs, and the stage. */
export type ListFilter = { status: ClaimStatus | undefined; owner: OwnerFilter | undefined; asked?: OwnerFilter | undefined; stage?: Stage | undefined };

const NO_FILTER: ListFilter = { status: undefined, owner: undefined };

/**
 * The filter the page is not under, if any: an API applies one only when it says so. When the address asked for an
 * owner filter, even one not sent because the role may not own claims, the API must also show it knows owners at all,
 * with an owner field in its answer, null included: an older API without one would show every claim. A stage filter
 * sent must come back as the stage of the page.
 */
export function unappliedFilter(page: ClaimPage, { owner, asked = owner, stage }: ListFilter): "owner-filter-not-available" | "stage-filter-not-available" | undefined {
  if ((owner !== undefined && page.owner !== owner) || (asked !== undefined && page.owner === undefined)) return "owner-filter-not-available";
  if (stage !== undefined && page.stage !== stage) return "stage-filter-not-available";
  return undefined;
}

/** The view of the first page. */
export function firstPage(outcome: Outcome<ClaimPage>, filter: ListFilter = NO_FILTER): ListView {
  const unapplied = outcome.kind === "loaded" ? unappliedFilter(outcome.value, filter) : undefined;
  if (unapplied !== undefined) return { kind: unapplied };
  if (outcome.kind === "loaded") return { kind: "shown", claims: outcome.value.data, nextCursor: outcome.value.nextCursor, more: "idle" };
  if (outcome.kind === "signed-out") return { kind: "signed-out" };
  return outcome.kind === "failed" ? { kind: "failed" } : { kind: "not-available" };
}

/** Adds the next page below the claims that are shown. A failure keeps them, and lets the person try again. */
export function appendPage(view: ListView, outcome: Outcome<ClaimPage>, filter: ListFilter = NO_FILTER): ListView {
  if (view.kind !== "shown") return view;
  if (outcome.kind === "signed-out") return { kind: "signed-out" };
  if (outcome.kind !== "loaded") return { ...view, more: "failed" };
  const unapplied = unappliedFilter(outcome.value, filter);
  if (unapplied !== undefined) return { kind: unapplied };
  return { kind: "shown", claims: [...view.claims, ...outcome.value.data], nextCursor: outcome.value.nextCursor, more: "idle" };
}

/** The list of one organisation under one filter, and which first-page question it came from. */
export type ListState = { key: string; generation: number; view: ListView };

/** A question for the next page: the list it was asked for, and the cursor it was asked with. */
export type MoreRequest = { key: string; generation: number; cursor: string };

/** Adds a next page only to the list that asked for it, while that list still ends at the same cursor. */
export function finishMore(state: ListState, request: MoreRequest, outcome: Outcome<ClaimPage>, filter: ListFilter = NO_FILTER): ListState {
  const { view } = state;
  const current = state.key === request.key && state.generation === request.generation && view.kind === "shown" && view.nextCursor === request.cursor;
  return current ? { ...state, view: appendPage(view, outcome, filter) } : state;
}

/** What a list asks the API for: the filters sent, never the owner filter only the address asked for. */
const queryOf = ({ status, owner, stage }: ListFilter): ListQuery => (stage === undefined ? { status, owner } : { status, owner, stage });

/**
 * Loads the first page of a list and then its next pages. A new list (another filter or organisation) cancels every
 * question of the one before, and an answer that still arrives is never added to the new list.
 */
export function createClaimPager(load: (query: ListQuery, signal: AbortSignal) => Promise<Outcome<ClaimPage>>, show: (state: ListState) => void) {
  let controller = new AbortController();
  let generation = 0;
  let filter: ListFilter = NO_FILTER;
  let state: ListState | undefined;
  const set = (next: ListState) => {
    state = next;
    show(next);
  };
  return {
    start(key: string, nextFilter: ListFilter): void {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      generation += 1;
      const started = generation;
      filter = nextFilter;
      const shown = filter;
      set({ key, generation: started, view: { kind: "loading" } });
      void load(queryOf(shown), signal).then((outcome) => {
        if (!signal.aborted) set({ key, generation: started, view: firstPage(outcome, shown) });
      });
    },
    more(): void {
      if (state === undefined || state.view.kind !== "shown" || state.view.nextCursor === null || state.view.more === "loading") return;
      const request: MoreRequest = { key: state.key, generation: state.generation, cursor: state.view.nextCursor };
      set({ ...state, view: { ...state.view, more: "loading" } });
      const { signal } = controller;
      const shown = filter;
      void load({ ...queryOf(shown), cursor: request.cursor }, signal).then((outcome) => {
        if (!signal.aborted && state !== undefined) set(finishMore(state, request, outcome, shown));
      });
    },
    stop(): void {
      controller.abort();
    },
  };
}

/**
 * Sends filings for one form and hands on their results only while the form is there. A result that arrives after the
 * form went away, such as after the person or organisation changed, is dropped, redirect included.
 */
export function createFilingSender(file: (claim: NewClaim) => Promise<Filing>, handle: (filing: Filing) => void) {
  let active = false;
  return {
    start(): void {
      active = true;
    },
    stop(): void {
      active = false;
    },
    send(claim: NewClaim): void {
      void file(claim).then((filing) => {
        if (active) handle(filing);
      });
    },
  };
}

/** Whether a claim can still be approved or rejected. */
export const isUndecided = (claim: Pick<Claim, "status">) => claim.status === "open" || claim.status === "in review";

export type DecisionAction = "approve" | "reject";

export const NOTE_LIMIT = 1_000;

/**
 * What a decision came to. "already-decided" is someone who decided first. "not-permitted" is a decision the person may
 * not make: their role does not allow it, or they filed the claim. "not-available" is any 404: the claim was
 * just loaded, so a 404 is an API without decisions, such as an older one. "unconfirmed" is an answer that never came,
 * or one that is no clear refusal, such as a server error: the decision may have been made. "details-changed" is a claim
 * whose incident details someone changed since the page loaded them: nothing was decided. "conditions-open" is an
 * approval refused because a blocking condition is open, as one someone added or reopened meanwhile: nothing was decided.
 */
export type DecisionResult =
  | { kind: "decided"; claim: Claim }
  | { kind: "already-decided" }
  | { kind: "details-changed" }
  /** The decision named the version of the incident details, and the API refused the body: it is older than this page. */
  | { kind: "older-api" }
  | { kind: "refused"; message: string }
  | { kind: "not-permitted"; message: string }
  | { kind: "conditions-open"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const ALREADY_DECIDED = "Someone already decided this claim.";
export const DECISIONS_NOT_AVAILABLE = "Decisions are not available yet.";
export const DECISION_UNCONFIRMED = "We could not confirm the decision. Reload the page to see whether it was made.";
export const DETAILS_CHANGED_BEFORE_DECISION = "The incident details changed since you opened the claim. Check them, then decide again.";
export const OLDER_API_DECISION = "Nothing was decided: the service runs an older version than this page. Copy your note if you want to keep it, then reload the page and decide again.";

/**
 * Approves or rejects a claim, with a note when there is one, and the version of the incident details the person saw
 * when the claim has one, so nothing is decided on details that changed since.
 */
export async function decideClaim(organisationId: number, claimId: number, action: DecisionAction, note: string, detailsVersion?: number): Promise<DecisionResult> {
  const body: { note?: string; detailsVersion?: number } = {};
  if (note.trim() !== "") body.note = note;
  if (typeof detailsVersion === "number") body.detailsVersion = detailsVersion;
  let response: Response;
  try {
    response = await api(`${listAddress(organisationId)}/${claimId}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have made the decision all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  // Only the claim that was asked about, with the status that was asked for, confirms the decision.
  const expected = action === "approve" ? "approved" : "rejected";
  if (response.ok) return isClaim(answer) && answer.id === claimId && answer.status === expected ? { kind: "decided", claim: answer } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  const error = readApiError(answer);
  if (response.status === 409) return error?.code === "details_changed" ? { kind: "details-changed" } : { kind: "already-decided" };
  // Only these are clear refusals. Any other answer says nothing about whether the decision was made.
  if (![400, 403, 415].includes(response.status)) return { kind: "unconfirmed" };
  if (response.status === 403 && error?.code === "conditions_open") return { kind: "conditions-open", message: error.message };
  if (response.status === 403 && error !== undefined && (error.code === "not_permitted" || error.code === "own_claim")) return { kind: "not-permitted", message: error.message };
  // The API of this page refuses a decision with 400 only for a note, which the page checks before sending. Any other
  // 400 to a body with a version comes from an older API that does not know the field: nothing was decided, and the
  // decision is never sent again without the version, which would skip the check of the details.
  if (response.status === 400 && body.detailsVersion !== undefined && error?.field !== "note") return { kind: "older-api" };
  return { kind: "refused", message: error?.message ?? "The decision was not accepted." };
}
