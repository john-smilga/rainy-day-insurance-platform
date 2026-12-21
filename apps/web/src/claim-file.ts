import { api } from "./api";
import { bodyOf, type Claim, isClaim, isUndecided, readApiError } from "./claims";
import { reloadingMessage } from "./owner-section";

export const statusColor: Record<string, "amber" | "sky" | "lime" | "red"> = { open: "amber", "in review": "sky", approved: "lime", rejected: "red" };
export const UNASSIGNED = "Unassigned";
export const UNKNOWN_OWNER = "Unknown";
export const NOT_RECORDED = "Not recorded";
export const NOT_SET = "Not set";
export const DECIDED_BEFORE_SIGN_IN = "Decided before sign-in existed";

/** What can cause a loss, with its words, in the order of the form. The API keeps the same list. */
export const CAUSES = [
  ["storm", "Storm, wind or hail"],
  ["flood", "Flood"],
  ["water_leak", "Water leak"],
  ["fire", "Fire or smoke"],
  ["theft", "Theft or break-in"],
  ["collision", "Collision"],
  ["accidental_damage", "Accidental damage"],
  ["illness_or_injury", "Illness or injury"],
  ["travel_disruption", "Travel disruption"],
  ["lost_luggage", "Lost or delayed luggage"],
  ["other", "Something else"],
] as const;

const LABELS = new Map<string, string>(CAUSES);

/** A cause in words. One this app does not know, as one added later, shows as its value with spaces. */
export const causeLabel = (value: string) => LABELS.get(value) ?? value.replaceAll("_", " ");

const isCause = (value: string) => LABELS.has(value);

export const PLACE_LIMIT = 200;
const EARLIEST_INCIDENT = "2000-01-01";

/** Today in UTC, as the API counts days, such as "2026-12-21". */
export const todayInUtc = (now: Date) => now.toISOString().slice(0, 10);

/**
 * A deadline with its state: done once its step happened, overdue once its day has passed in UTC, else the day alone.
 * "Not set" without a day.
 */
export function deadlineText(dueOn: string | null | undefined, done: boolean, today: string): string {
  if (dueOn === null || dueOn === undefined) return NOT_SET;
  if (done) return `${dueOn}, done`;
  return today > dueOn ? `${dueOn}, overdue` : dueOn;
}

/** The inputs of the incident details, as typed. */
export type IncidentValues = { incidentOn: string; incidentPlace: string; cause: string };

export type IncidentField = keyof IncidentValues;

/** The errors of the incident details, by input, and one for the whole form. */
export type DetailsErrors = Partial<Record<IncidentField | "form", string>>;

/** A real day of the calendar, written as the API writes it. */
function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Counted in code points, as the API counts them, so an emoji is one character. */
const placeLength = (place: string) => [...place.trim()].length;

/** The error of a day, if any: a real day from 2000 on, not after `latest`. */
function dayError(value: string, latest: string, latestMessage: string): string | undefined {
  if (!isDay(value) || value < EARLIEST_INCIDENT) return "Enter the day it happened, such as 2026-12-01.";
  return value > latest ? latestMessage : undefined;
}

function placeError(value: string): string | undefined {
  if (value.includes("\u0000")) return "Remove the null character from this text.";
  const length = placeLength(value);
  if (length === 0) return "Say where it happened.";
  return length > PLACE_LIMIT ? `Keep it to ${PLACE_LIMIT} characters; this has ${length}.` : undefined;
}

const causeError = (value: string) => (isCause(value) ? undefined : "Choose a cause from the list.");

const NOT_AFTER_TODAY = "Enter a day that is not after today.";

/** The three facts of a new claim, all required, or their errors. */
export function checkFiledIncident(values: IncidentValues, today: string): { ok: true; incident: IncidentValues } | { ok: false; errors: DetailsErrors } {
  const errors: DetailsErrors = {};
  const day = values.incidentOn === "" ? "Enter the day it happened." : dayError(values.incidentOn, today, NOT_AFTER_TODAY);
  const place = placeError(values.incidentPlace);
  const cause = values.cause === "" ? "Choose a cause." : causeError(values.cause);
  if (day !== undefined) errors.incidentOn = day;
  if (place !== undefined) errors.incidentPlace = place;
  if (cause !== undefined) errors.cause = cause;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, incident: { incidentOn: values.incidentOn, incidentPlace: values.incidentPlace.trim(), cause: values.cause } };
}

/** A change of the incident details: only those that differ from the claim. */
export type DetailsChange = Partial<IncidentValues>;

const REMOVED: Record<IncidentField, string> = {
  incidentOn: "A recorded date cannot be removed; correct it instead.",
  incidentPlace: "A recorded place cannot be removed; correct it instead.",
  cause: "A recorded cause cannot be removed; correct it instead.",
};

/**
 * The facts of the draft that differ from the claim, each checked. A fact that was empty and is left empty is fine; a
 * recorded one cannot be emptied, only corrected.
 */
export function changedFacts(
  claim: Pick<Claim, "incidentOn" | "incidentPlace" | "cause" | "reportedOn">,
  draft: IncidentValues,
  today: string,
): { kind: "changed"; change: DetailsChange } | { kind: "invalid"; errors: DetailsErrors } | { kind: "unchanged" } {
  const change: DetailsChange = {};
  const errors: DetailsErrors = {};
  const typed: IncidentValues = { incidentOn: draft.incidentOn, incidentPlace: draft.incidentPlace.trim(), cause: draft.cause };
  const latest = claim.reportedOn < today ? claim.reportedOn : today;
  const latestMessage = claim.reportedOn < today ? `Enter a day on or before the day the claim was reported, ${claim.reportedOn}.` : NOT_AFTER_TODAY;
  const checks: Record<IncidentField, (value: string) => string | undefined> = {
    incidentOn: (value) => dayError(value, latest, latestMessage),
    incidentPlace: placeError,
    cause: causeError,
  };
  for (const field of ["incidentOn", "incidentPlace", "cause"] as const) {
    const stored = claim[field] ?? "";
    const value = typed[field];
    if (value === stored) continue;
    const error = value === "" ? REMOVED[field] : checks[field](value);
    if (error !== undefined) errors[field] = error;
    else change[field] = value;
  }
  if (Object.keys(errors).length > 0) return { kind: "invalid", errors };
  return Object.keys(change).length === 0 ? { kind: "unchanged" } : { kind: "changed", change };
}

/**
 * What saving the details came to. "details-changed" and "already-decided" are someone who came first: the claim is
 * loaded again. "unconfirmed" is an answer that never came, or no clear one: the change may have been saved.
 */
export type DetailsResult =
  | { kind: "saved"; claim: Claim }
  | { kind: "details-changed" }
  | { kind: "already-decided" }
  | { kind: "invalid"; errors: DetailsErrors }
  | { kind: "refused"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const DETAILS_CHANGED = "Someone changed the incident details first. They now show the newest values.";
export const DETAILS_DECIDED = "This claim was decided, so its details can no longer change.";
export const EDITING_NOT_AVAILABLE = "Editing is not available yet.";
export const DETAILS_UNCONFIRMED = "We could not confirm the change. Reload the page to see whether it was saved.";

const TIMEOUT_MS = 8_000;
const INCIDENT_FIELDS: readonly string[] = ["incidentOn", "incidentPlace", "cause"] satisfies IncidentField[];
const isIncidentField = (name: string | undefined): name is IncidentField => name !== undefined && INCIDENT_FIELDS.includes(name);

/** Sends only the changed facts, with the version they were changed from. */
export async function saveDetails(organisationId: number, claimId: number, version: number, change: DetailsChange): Promise<DetailsResult> {
  let response: Response;
  try {
    response = await api(`/api/v1/organisations/${organisationId}/claims/${claimId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ detailsVersion: version, ...change }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have saved the change all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const body = await bodyOf(response);
  // Only the claim that was asked about, with its version, confirms the change.
  if (response.ok) return isClaim(body) && body.id === claimId && typeof body.detailsVersion === "number" ? { kind: "saved", claim: body } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  const error = readApiError(body);
  if (response.status === 409 && error?.code === "details_changed") return { kind: "details-changed" };
  if (response.status === 409 && error?.code === "already_decided") return { kind: "already-decided" };
  // Only these are clear refusals. Any other answer says nothing about whether the change was saved.
  if (![400, 403, 409, 415].includes(response.status)) return { kind: "unconfirmed" };
  if (response.status === 400 && isIncidentField(error?.field)) return { kind: "invalid", errors: { [error.field]: error.message } };
  return { kind: "refused", message: error?.message ?? "The change was not accepted." };
}

/** An open form of the incident details, tied to the version it was opened on. */
export type DetailsDraft = IncidentValues & { version: number };

/** A form filled from the claim, or nothing for a claim without a version, as from an older API. */
export function draftFrom(claim: Claim): DetailsDraft | undefined {
  if (typeof claim.detailsVersion !== "number") return undefined;
  return { version: claim.detailsVersion, incidentOn: claim.incidentOn ?? "", incidentPlace: claim.incidentPlace ?? "", cause: claim.cause ?? "" };
}

/** The draft while the claim shown is still at its version; once the version moved, the form closes. */
export const followDetailsDraft = (draft: DetailsDraft | undefined, claim: Pick<Claim, "detailsVersion">): DetailsDraft | undefined =>
  draft !== undefined && draft.version === claim.detailsVersion ? draft : undefined;

/**
 * The message after saving, if any. After someone came first, the reloading message shows until the claim as it is now
 * arrived (`settled`), and only then what happened.
 */
export function detailsMessage(result: DetailsResult | undefined, settled: boolean): string | undefined {
  if (result === undefined || result.kind === "saved" || result.kind === "invalid") return undefined;
  if (result.kind === "details-changed") return settled ? DETAILS_CHANGED : reloadingMessage("after-conflict");
  if (result.kind === "already-decided") return settled ? DETAILS_DECIDED : reloadingMessage("after-conflict");
  if (result.kind === "refused") return result.message;
  if (result.kind === "not-available") return EDITING_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to change the details.";
  return DETAILS_UNCONFIRMED;
}

/**
 * What is left of a result once the claim was loaded again. That someone came first stays. A passing failure no longer
 * holds after a load that started after the answer; one that started before it says nothing about it.
 */
export function detailsResultAfterLoad(result: DetailsResult | undefined, loadedAt: number, answeredAt: number): DetailsResult | undefined {
  if (result?.kind === "details-changed" || result?.kind === "already-decided") return result;
  return loadedAt >= answeredAt ? undefined : result;
}

/** Whether the details can be edited: by a role that may, on a claim with a version that is not decided yet. */
export const editsDetails = (claim: Pick<Claim, "detailsVersion" | "status">, canEdit: boolean) =>
  canEdit && typeof claim.detailsVersion === "number" && isUndecided(claim);
