import { api } from "./api";
import { bodyOf, readApiError } from "./claims";
import { REASON_LIMIT, TITLE_LIMIT } from "./conditions";

/** An entry of the organisation's condition library, as the API gives it. A condition copies one and never reads it again. */
export type ConditionTemplate = { id: number; title: string; reason: string; blocking: boolean; dueInDays: number | null; active: boolean; version: number };

/** The most days the API takes for a due date. */
export const DUE_IN_DAYS_LIMIT = 365;

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isPositiveId = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const isDays = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= DUE_IN_DAYS_LIMIT;

export function isTemplate(value: unknown): value is ConditionTemplate {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const days = fields.get("dueInDays");
  return (
    isPositiveId(fields.get("id")) &&
    isPositiveId(fields.get("version")) &&
    typeof fields.get("title") === "string" &&
    typeof fields.get("reason") === "string" &&
    typeof fields.get("blocking") === "boolean" &&
    typeof fields.get("active") === "boolean" &&
    (days === null || isDays(days))
  );
}

export function isTemplateList(value: unknown): value is { data: ConditionTemplate[] } {
  const data = fieldsOf(value)?.get("data");
  return Array.isArray(data) && data.every(isTemplate);
}

/** What a load of the library came to. "not-available" is any 404: an API without the library, such as an older one. */
export type TemplateList = { kind: "loaded"; templates: ConditionTemplate[] } | { kind: "signed-out" } | { kind: "not-available" } | { kind: "failed" };

const TIMEOUT_MS = 8_000;

const libraryAddress = (organisationId: number) => `/api/v1/organisations/${organisationId}/condition-templates`;

/** The library of the organisation, active entries first. */
export async function loadTemplates(organisationId: number, signal: AbortSignal): Promise<TemplateList> {
  try {
    const response = await api(libraryAddress(organisationId), { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body = await bodyOf(response);
    if (!response.ok || !isTemplateList(body)) return { kind: "failed" };
    return { kind: "loaded", templates: body.data };
  } catch {
    return { kind: "failed" };
  }
}

/** A new entry as the form sends it. */
export type NewTemplate = { title: string; reason: string; blocking: boolean; dueInDays: number | null };

/** A change of an entry: only the fields that differ from the entry shown. */
export type TemplateChange = Partial<NewTemplate & { active: boolean }>;

/** The inputs of the library's form, as typed. */
export type TemplateInput = { title: string; reason: string; blocking: boolean; dueInDays: string };

export type TemplateErrors = Partial<Record<"title" | "reason" | "dueInDays", string>>;

/** The error of a text, counted in code points without the spaces around it, as the API counts them. */
function textError(text: string, limit: number, what: string): string | undefined {
  if (text.includes("\u0000")) return "Remove the null character from this text.";
  const { length } = [...text.trim()];
  if (length === 0) return `Enter ${what}.`;
  return length <= limit ? undefined : `Keep ${what} to ${limit.toLocaleString("en-US")} characters; this has ${length.toLocaleString("en-US")}.`;
}

/** Checks the library's form with the same limits as the API, and gives the entry to send or the errors. */
export function checkTemplate(input: TemplateInput): { ok: true; template: NewTemplate } | { ok: false; errors: TemplateErrors } {
  const errors: TemplateErrors = {};
  const title = textError(input.title, TITLE_LIMIT, "a title");
  const reason = textError(input.reason, REASON_LIMIT, "a reason");
  const days = input.dueInDays.trim();
  if (title !== undefined) errors.title = title;
  if (reason !== undefined) errors.reason = reason;
  if (days !== "" && !(/^\d{1,3}$/.test(days) && isDays(Number(days)))) errors.dueInDays = `Enter a whole number of days from 1 to ${DUE_IN_DAYS_LIMIT}, or leave it empty.`;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, template: { title: input.title.trim(), reason: input.reason.trim(), blocking: input.blocking, dueInDays: days === "" ? null : Number(days) } };
}

/** The inputs of the form filled with an entry. */
export const inputOf = (template: ConditionTemplate): TemplateInput => ({
  title: template.title,
  reason: template.reason,
  blocking: template.blocking,
  dueInDays: template.dueInDays === null ? "" : String(template.dueInDays),
});

/** The fields of a checked form that differ from the entry shown; empty when nothing does. */
export function templateChangeOf(template: ConditionTemplate, checked: NewTemplate): TemplateChange {
  return {
    ...(checked.title === template.title ? {} : { title: checked.title }),
    ...(checked.reason === template.reason ? {} : { reason: checked.reason }),
    ...(checked.blocking === template.blocking ? {} : { blocking: checked.blocking }),
    ...(checked.dueInDays === template.dueInDays ? {} : { dueInDays: checked.dueInDays }),
  };
}

/** The due day of a condition started from an entry: today in UTC plus its days, or empty without them. */
export function dueOnFor(template: Pick<ConditionTemplate, "dueInDays">, today: string): string {
  if (template.dueInDays === null) return "";
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + template.dueInDays);
  return day.toISOString().slice(0, 10);
}

/**
 * What a write to the library came to. "template-changed" is someone who changed the entry first. "not-available" is
 * any 404. "unconfirmed" is an answer that never came, or one that is no clear refusal: the write may have been made.
 */
export type TemplateResult =
  | { kind: "changed"; template: ConditionTemplate }
  | { kind: "template-changed" }
  | { kind: "refused"; message: string; field?: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

/** Sends a write. Only an answer that `confirms` counts as made. */
async function write(address: string, method: "POST" | "PATCH", body: object, confirms: (template: ConditionTemplate) => boolean): Promise<TemplateResult> {
  let response: Response;
  try {
    response = await api(address, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    // A time limit or a dropped connection: the API may have made the write all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  if (response.ok) return isTemplate(answer) && confirms(answer) ? { kind: "changed", template: answer } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  if (response.status === 409) return { kind: "template-changed" };
  // Only these are clear refusals. Any other answer says nothing about whether the write was made.
  if (![400, 403, 422].includes(response.status)) return { kind: "unconfirmed" };
  const error = readApiError(answer);
  const message = error?.message ?? "The change was not accepted.";
  return error?.field === undefined ? { kind: "refused", message } : { kind: "refused", message, field: error.field };
}

/** Adds an entry to the library. Any entry in the answer confirms it. */
export function addTemplate(organisationId: number, template: NewTemplate): Promise<TemplateResult> {
  return write(libraryAddress(organisationId), "POST", template, () => true);
}

/** Changes an entry at the version seen. Only that entry at a newer version confirms it. */
export function changeTemplate(organisationId: number, template: Pick<ConditionTemplate, "id" | "version">, change: TemplateChange): Promise<TemplateResult> {
  const { id, version } = template;
  return write(`${libraryAddress(organisationId)}/${id}`, "PATCH", { version, ...change }, (answer) => answer.id === id && answer.version > version);
}
