import { api } from "./api";
import { bodyOf, readApiError } from "./claims";
import type { Permission } from "./session";

/** The statuses of a condition. The API keeps the same list. */
export const CONDITION_STATUSES = ["open", "received", "cleared", "waived"] as const;
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];

const LABELS: Record<ConditionStatus, string> = { open: "Open", received: "Received", cleared: "Cleared", waived: "Waived" };

export const isConditionStatus = (value: unknown): value is ConditionStatus => CONDITION_STATUSES.some((status) => status === value);

/** A status in words. One this app does not know, as one added later, shows as its value with spaces, first letter capital. */
export function conditionStatusLabel(value: string): string {
  if (isConditionStatus(value)) return LABELS[value];
  const words = value.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

type StatusColor = "amber" | "sky" | "green" | "zinc";

const COLORS: Record<ConditionStatus, StatusColor> = { open: "amber", received: "sky", cleared: "green", waived: "zinc" };

/** The colour of a status's badge, zinc for one this app does not know. */
export const conditionStatusColor = (value: string): StatusColor => (isConditionStatus(value) ? COLORS[value] : "zinc");

export type ConditionPermission = Extract<Permission, "conditions.manage" | "conditions.clear" | "conditions.waive">;

/** A move of a condition's status, with the permission it needs and whether it needs a note. */
export type ConditionMove = { from: ConditionStatus; to: ConditionStatus; permission: ConditionPermission; needsNote: boolean };

/** The moves of the API, in its order. */
export const CONDITION_MOVES: readonly ConditionMove[] = [
  { from: "open", to: "received", permission: "conditions.manage", needsNote: false },
  { from: "received", to: "open", permission: "conditions.manage", needsNote: false },
  { from: "open", to: "cleared", permission: "conditions.clear", needsNote: false },
  { from: "received", to: "cleared", permission: "conditions.clear", needsNote: false },
  { from: "cleared", to: "open", permission: "conditions.clear", needsNote: false },
  { from: "open", to: "waived", permission: "conditions.waive", needsNote: true },
  { from: "received", to: "waived", permission: "conditions.waive", needsNote: true },
  { from: "waived", to: "open", permission: "conditions.waive", needsNote: false },
];

/** The moves from the condition's status that the person may make. */
export function movesFor(condition: Pick<Condition, "status">, allows: (permission: ConditionPermission) => boolean): ConditionMove[] {
  return CONDITION_MOVES.filter((move) => move.from === condition.status && allows(move.permission));
}

/** Whether a condition still waits after its due day, in UTC: only one that is open or received. */
export const isOverdue = (condition: Pick<Condition, "dueOn" | "status">, today: string) =>
  condition.dueOn !== null && condition.dueOn < today && (condition.status === "open" || condition.status === "received");

/** A condition of a claim, as the API gives it. Its status is any text, so one of a newer API still shows. */
export type Condition = {
  id: number;
  claimId: number;
  title: string;
  reason: string;
  blocking: boolean;
  status: string;
  statusNote: string | null;
  ownerId: number | null;
  owner: string | null;
  dueOn: string | null;
  createdBy: string | null;
  createdOn: string;
  version: number;
};

/** A person of the organisation who may own a condition. The API names their role, which this app only shows. */
export type ConditionOwner = { id: number; name: string; role: string };

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isPositiveId = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";

export function isCondition(value: unknown): value is Condition {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const ownerId = fields.get("ownerId");
  return (
    isPositiveId(fields.get("id")) &&
    isPositiveId(fields.get("claimId")) &&
    isPositiveId(fields.get("version")) &&
    ["title", "reason", "status", "createdOn"].every((name) => typeof fields.get(name) === "string") &&
    ["statusNote", "owner", "dueOn", "createdBy"].every((name) => isTextOrNull(fields.get(name))) &&
    typeof fields.get("blocking") === "boolean" &&
    (ownerId === null || isPositiveId(ownerId))
  );
}

function isConditionOwner(value: unknown): value is ConditionOwner {
  const fields = fieldsOf(value);
  return fields !== undefined && isPositiveId(fields.get("id")) && typeof fields.get("name") === "string" && typeof fields.get("role") === "string";
}

/** The answer of the list: the conditions of the claim and the people who may own one. */
export function isConditionList(value: unknown): value is { data: Condition[]; owners: ConditionOwner[] } {
  const fields = fieldsOf(value);
  const data = fields?.get("data");
  const owners = fields?.get("owners");
  return Array.isArray(data) && data.every(isCondition) && Array.isArray(owners) && owners.every(isConditionOwner);
}

/**
 * What a load of the conditions came to. "not-available" is any 404: the claim was just loaded, so a 404 is an API
 * without conditions, such as an older one.
 */
export type ConditionList = { kind: "loaded"; conditions: Condition[]; owners: ConditionOwner[] } | { kind: "signed-out" } | { kind: "not-available" } | { kind: "failed" };

const TIMEOUT_MS = 8_000;

const conditionsAddress = (organisationId: number, claimId: number) => `/api/v1/organisations/${organisationId}/claims/${claimId}/conditions`;

/** The conditions of the claim, failed when any of them belongs to another claim. */
export async function loadConditions(organisationId: number, claimId: number, signal: AbortSignal): Promise<ConditionList> {
  try {
    const response = await api(conditionsAddress(organisationId, claimId), { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body = await bodyOf(response);
    if (!response.ok || !isConditionList(body) || body.data.some((condition) => condition.claimId !== claimId)) return { kind: "failed" };
    return { kind: "loaded", conditions: body.data, owners: body.owners };
  } catch {
    return { kind: "failed" };
  }
}

export const TITLE_LIMIT = 120;
export const REASON_LIMIT = 1_000;
export const NOTE_LIMIT = 1_000;
const LATEST_DUE = "2100-12-31";

/** A new condition as the form sends it. */
export type NewCondition = { title: string; reason: string; blocking: boolean; ownerId: number | null; dueOn: string | null };

/** The inputs of the add form, as typed. */
export type ConditionInput = { title: string; reason: string; blocking: boolean; ownerId: number | null; dueOn: string };

export type ConditionErrors = Partial<Record<"title" | "reason" | "dueOn", string>>;

/** The error of a text, counted in code points without the spaces around it, as the API counts them. */
function textError(text: string, limit: number, what: string): string | undefined {
  if (text.includes("\u0000")) return "Remove the null character from this text.";
  const { length } = [...text.trim()];
  if (length === 0) return `Enter ${what}.`;
  return length <= limit ? undefined : `Keep ${what} to ${limit.toLocaleString("en-US")} characters; this has ${length.toLocaleString("en-US")}.`;
}

/** The error of a due day: none for an empty one, else a real day from today to the last day the API takes. */
export function dueError(dueOn: string, today: string): string | undefined {
  if (dueOn === "") return undefined;
  const day = new Date(`${dueOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== dueOn) return "Enter a real date.";
  if (dueOn < today) return "Choose today or a later day.";
  return dueOn > LATEST_DUE ? "Choose a day before 2101." : undefined;
}

/** Checks the add form with the same limits as the API, and gives the condition to send or the errors. */
export function checkCondition(input: ConditionInput, today: string): { ok: true; condition: NewCondition } | { ok: false; errors: ConditionErrors } {
  const errors: ConditionErrors = {};
  const title = textError(input.title, TITLE_LIMIT, "a title");
  const reason = textError(input.reason, REASON_LIMIT, "a reason");
  const due = dueError(input.dueOn, today);
  if (title !== undefined) errors.title = title;
  if (reason !== undefined) errors.reason = reason;
  if (due !== undefined) errors.dueOn = due;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, condition: { title: input.title.trim(), reason: input.reason.trim(), blocking: input.blocking, ownerId: input.ownerId, dueOn: input.dueOn === "" ? null : input.dueOn } };
}

/** The error of a waiver's note, which must say why. */
export function waiveNoteError(note: string): string | undefined {
  if (note.trim() === "") return "Say why the condition is waived.";
  return textError(note, NOTE_LIMIT, "the note");
}

/** A change of a condition: only the fields that differ from the condition shown. */
export type ConditionChange = { ownerId?: number | null; dueOn?: string | null };

/** The fields of a change form that differ from the condition shown; empty when nothing does. */
export function changeOf(condition: Pick<Condition, "ownerId" | "dueOn">, ownerId: number | null, dueOn: string): ConditionChange {
  const due = dueOn === "" ? null : dueOn;
  return { ...(ownerId === condition.ownerId ? {} : { ownerId }), ...(due === condition.dueOn ? {} : { dueOn: due }) };
}

/**
 * What a change of a condition came to. "condition-changed" is someone who changed it first, and "claim-decided"
 * someone who decided the claim: the claim is loaded again. "not-available" is any 404: the claim was just loaded, so a
 * 404 is an API without conditions. "unconfirmed" is an answer that never came, or one that is no clear refusal, such as
 * a server error: the change may have been made.
 */
export type ConditionResult =
  | { kind: "changed"; condition: Condition }
  | { kind: "condition-changed" }
  | { kind: "claim-decided" }
  | { kind: "refused"; message: string; field?: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const CONDITION_CHANGED = "Someone changed this condition first. It now shows as it is.";
export const CLAIM_DECIDED_FIRST = "Someone decided this claim first.";
export const CONDITIONS_NOT_AVAILABLE = "Conditions are not available right now.";
export const CONDITIONS_UNCONFIRMED = "We could not confirm the change. Reload the page to see whether it was made.";

/** Sends a write. Only an answer that `confirms` counts as made. */
async function write(address: string, method: "POST" | "PATCH", body: object, confirms: (condition: Condition) => boolean): Promise<ConditionResult> {
  let response: Response;
  try {
    response = await api(address, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // A time limit or a dropped connection: the API may have made the change all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  if (response.ok) return isCondition(answer) && confirms(answer) ? { kind: "changed", condition: answer } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  const error = readApiError(answer);
  if (response.status === 409) return error?.code === "already_decided" ? { kind: "claim-decided" } : { kind: "condition-changed" };
  // Only these are clear refusals. Any other answer says nothing about whether the change was made.
  if (![400, 403, 422].includes(response.status)) return { kind: "unconfirmed" };
  const message = error?.message ?? "The change was not accepted.";
  return error?.field === undefined ? { kind: "refused", message } : { kind: "refused", message, field: error.field };
}

/** Adds a condition to a claim. Only a condition of that claim confirms it. */
export function addCondition(organisationId: number, claimId: number, condition: NewCondition): Promise<ConditionResult> {
  return write(conditionsAddress(organisationId, claimId), "POST", condition, (answer) => answer.claimId === claimId);
}

/** Changes the owner or due day of a condition at the version seen. Only that condition at a newer version confirms it. */
export function changeCondition(organisationId: number, condition: Pick<Condition, "id" | "claimId" | "version">, change: ConditionChange): Promise<ConditionResult> {
  const { id, claimId, version } = condition;
  return write(`${conditionsAddress(organisationId, claimId)}/${id}`, "PATCH", { version, ...change }, (answer) => answer.claimId === claimId && answer.id === id && answer.version > version);
}

/** Moves a condition from the status seen at the version seen. Only that condition, newer, at the status asked for confirms it. */
export function moveCondition(organisationId: number, condition: Pick<Condition, "id" | "claimId" | "version" | "status">, to: ConditionStatus, note?: string): Promise<ConditionResult> {
  const { id, claimId, version, status } = condition;
  const body = note === undefined ? { status: to, currentStatus: status, version } : { status: to, currentStatus: status, version, note };
  return write(`${conditionsAddress(organisationId, claimId)}/${id}/status`, "POST", body, (answer) => answer.claimId === claimId && answer.id === id && answer.version > version && answer.status === to);
}

/** The message after a change of a condition, if any. */
export function conditionMessage(result: ConditionResult | undefined): string | undefined {
  if (result === undefined || result.kind === "changed") return undefined;
  if (result.kind === "condition-changed") return CONDITION_CHANGED;
  if (result.kind === "claim-decided") return CLAIM_DECIDED_FIRST;
  if (result.kind === "refused") return result.message;
  if (result.kind === "not-available") return CONDITIONS_NOT_AVAILABLE;
  if (result.kind === "signed-out") return "Sign in again to change conditions.";
  return CONDITIONS_UNCONFIRMED;
}

/**
 * What is left of a result once the claim was loaded again. A passing failure no longer holds after a load that started
 * after the answer; one that started before it says nothing about it. That someone came first stays.
 */
export function conditionResultAfterLoad(result: ConditionResult | undefined, loadedAt: number, attemptAt: number): ConditionResult | undefined {
  if (result?.kind === "condition-changed" || result?.kind === "claim-decided") return result;
  return loadedAt >= attemptAt ? undefined : result;
}
