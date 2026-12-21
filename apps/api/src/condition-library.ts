// The organisation's library of standard conditions. Everyone who views claims reads it; managers and admins keep it.
// Adding a condition can start from an entry, whose values are copied, so a later change of the entry changes no
// condition. The organisation comes from the address, the person and their role from the session.

import { z } from "zod";
import { type Answer, NULL_CHARACTER } from "./claims.js";
import type { TemplateStore } from "./condition-library-store.js";
import { REASON_LIMIT, text, TITLE_LIMIT } from "./conditions.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { rolesWith } from "./roles.js";

/** The most entries one library holds, so its list needs no pages. */
export const TEMPLATE_LIMIT = 100;

/** The most days from the day of adding to the default due date. */
export const DUE_IN_DAYS_LIMIT = 365;

/** A library entry as the API gives it. */
export type ConditionTemplate = {
  id: number;
  title: string;
  reason: string;
  blocking: boolean;
  /** The default due date is the day of adding plus this many days; none when empty. */
  dueInDays: number | null;
  /** A turned-off entry is not offered when adding a condition. */
  active: boolean;
  /** Counts its changes; a change names the one the person saw. */
  version: number;
};

export type NewTemplate = { title: string; reason: string; blocking: boolean; dueInDays: number | null };

/** A change of an entry: only what is sent. */
export type TemplateChange = { title?: string; reason?: string; blocking?: boolean; dueInDays?: number | null; active?: boolean };

export type TemplateParts = { find: FindOrganisation; templates: TemplateStore };

const MESSAGES = {
  title: `Give the condition a title of 1 to ${TITLE_LIMIT} characters.`,
  reason: "Say why it is needed in 1 to 1,000 characters.",
  blocking: "Say whether the condition holds up the approval.",
  dueInDays: `Choose 1 to ${DUE_IN_DAYS_LIMIT} days, or no due date.`,
  active: "Say whether the entry is offered when adding a condition.",
  version: "Reload the library and try again.",
} as const;
type Field = keyof typeof MESSAGES;

const isField = (name: unknown): name is Field => typeof name === "string" && Object.hasOwn(MESSAGES, name);

const badInput = (field?: Field, message?: string): ErrorAnswer =>
  field === undefined ? apiError("bad_request", message === undefined ? {} : { message }) : apiError("bad_request", { field, message: message ?? MESSAGES[field] });

/** No field for a key of another name, else the first named input with its own message, or the null-character one. */
function refused(error: z.ZodError): ErrorAnswer {
  if (error.issues.some((issue) => issue.code === "unrecognized_keys")) return badInput();
  const issue = error.issues[0];
  const [name] = issue?.path ?? [];
  if (!isField(name)) return badInput();
  return badInput(name, issue?.message === NULL_CHARACTER ? NULL_CHARACTER : undefined);
}

const dueInDays = z.int().min(1).max(DUE_IN_DAYS_LIMIT).nullable();

// Strict, so a field of another name is refused rather than dropped without a word.
const newTemplateBody = z.strictObject({ title: text(TITLE_LIMIT), reason: text(REASON_LIMIT), blocking: z.boolean(), dueInDays });

const changeBody = z.strictObject({
  version: z.int().min(1).max(LARGEST_ID),
  title: text(TITLE_LIMIT).optional(),
  reason: text(REASON_LIMIT).optional(),
  blocking: z.boolean().optional(),
  dueInDays: dueInDays.optional(),
  active: z.boolean().optional(),
});

/** The body of a new entry, checked. Text is trimmed. */
export function readNewTemplate(body: unknown): { ok: true; template: NewTemplate } | { ok: false; answer: ErrorAnswer } {
  const parsed = newTemplateBody.safeParse(body);
  return parsed.success ? { ok: true, template: parsed.data } : { ok: false, answer: refused(parsed.error) };
}

/** The body of a change of an entry, checked: at least one field, with the version the person saw. */
export function readTemplateChange(body: unknown): { ok: true; version: number; change: TemplateChange } | { ok: false; answer: ErrorAnswer } {
  const parsed = changeBody.safeParse(body);
  if (!parsed.success) return { ok: false, answer: refused(parsed.error) };
  const { version, ...sent } = parsed.data;
  const change: TemplateChange = {};
  if (sent.title !== undefined) change.title = sent.title;
  if (sent.reason !== undefined) change.reason = sent.reason;
  if (sent.blocking !== undefined) change.blocking = sent.blocking;
  if (sent.dueInDays !== undefined) change.dueInDays = sent.dueInDays;
  if (sent.active !== undefined) change.active = sent.active;
  if (Object.keys(change).length === 0) return { ok: false, answer: badInput(undefined, "Change at least one field of the entry.") };
  return { ok: true, version, change };
}

/** Whether a write gave back an entry rather than a title someone else holds. */
const isTemplate = (written: ConditionTemplate | { kind: "title-taken" }): written is ConditionTemplate => !("kind" in written);

const titleTaken = () => apiError("template_title_taken", { field: "title" });

/** The library of the organisation, active entries first, then by title. It holds no people and no claim. */
export async function answerTemplateList(email: string, organisationId: unknown, { find, templates }: TemplateParts): Promise<Answer<{ data: ConditionTemplate[] }>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  return { status: 200, body: { data: await templates.list(checked.id) } };
}

/**
 * Adds an active entry to the organisation's library, by the signed-in person. It is added first; only when nothing was
 * added are the reasons looked up, in this order: a full library, a title the library holds already, and a person
 * removed or without the permission a moment ago.
 */
export async function answerTemplateAdding(email: string, organisationId: unknown, body: unknown, { find, templates }: TemplateParts): Promise<Answer<ConditionTemplate>> {
  const checked = await checkOrganisation(email, organisationId, find, "library.manage");
  if (!checked.ok) return checked.answer;
  const read = readNewTemplate(body);
  if (!read.ok) return read.answer;
  const actor = { kind: "person" as const, personId: checked.personId };
  const added = await templates.add(checked.id, read.template, email, rolesWith("library.manage"), actor);
  if (added !== undefined) return isTemplate(added) ? { status: 201, body: added } : titleTaken();
  if ((await templates.count(checked.id)) >= TEMPLATE_LIMIT) return apiError("too_many_templates");
  if (await templates.titleTaken(checked.id, read.template.title, null)) return titleTaken();
  const again = await checkOrganisation(email, organisationId, find, "library.manage");
  return again.ok ? apiError("no_organisation") : again.answer;
}

/** Whether every value sent is the one the entry holds already. */
const sameAsStored = (change: TemplateChange, stored: ConditionTemplate) =>
  (Object.keys(change) as (keyof TemplateChange)[]).every((key) => change[key] === stored[key]);

/**
 * Changes an entry of the organisation's library while its version is still the one the signed-in person saw. Only
 * when nothing changed are the reasons looked up, in this order: no such entry in the organisation, another version, a
 * new title another entry holds, and a person removed or without the permission a moment ago. Nothing to change gives
 * the entry as it is.
 */
export async function answerTemplateChange(
  email: string,
  organisationId: unknown,
  templateId: unknown,
  body: unknown,
  { find, templates }: TemplateParts,
): Promise<Answer<ConditionTemplate>> {
  const checked = await checkOrganisation(email, organisationId, find, "library.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(templateId);
  if (id === undefined) return apiError("not_found");
  const read = readTemplateChange(body);
  if (!read.ok) return read.answer;
  const actor = { kind: "person" as const, personId: checked.personId };
  const changed = await templates.change(checked.id, id, read.change, read.version, email, rolesWith("library.manage"), actor);
  if (changed !== undefined) return isTemplate(changed) ? { status: 200, body: changed } : titleTaken();
  const stored = await templates.find(checked.id, id);
  if (stored === undefined) return apiError("not_found");
  if (stored.version !== read.version) return apiError("template_changed");
  const { title } = read.change;
  if (title !== undefined && (await templates.titleTaken(checked.id, title, id))) return titleTaken();
  // The membership and role are read again, so someone removed or without the permission a moment ago never sees the
  // entry, not even when there was nothing to change.
  const again = await checkOrganisation(email, organisationId, find, "library.manage");
  if (!again.ok) return again.answer;
  if (sameAsStored(read.change, stored)) return { status: 200, body: stored };
  // Still allowed, so the entry changed and changed back while this change waited.
  return apiError("template_changed");
}
