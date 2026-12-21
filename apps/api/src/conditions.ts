// The conditions of a claim: what must be satisfied before it can be approved. The organisation comes from the address,
// the person and their role from the session. The statements check the claim, the version and the status the person
// saw, and the database refuses any other move of the status and any change after the decision, whoever writes it.

import { z } from "zod";
import { type Answer, type ClaimStore, NOTE_LIMIT, NULL_CHARACTER, UNDECIDED, withoutNull } from "./claims.js";
import type { TemplateStore } from "./condition-library-store.js";
import type { ConditionStore } from "./condition-store.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { can, type Permission, type Role, rolesWith } from "./roles.js";

export const CONDITION_STATUSES = ["open", "received", "cleared", "waived"] as const;
export type ConditionStatus = (typeof CONDITION_STATUSES)[number];

/** The statuses in which a blocking condition still holds up the approval. Received waits to be checked. */
export const OPEN_STATUSES: readonly ConditionStatus[] = ["open", "received"];

/** The most conditions one claim can have, so its list needs no pages. */
export const CONDITION_LIMIT = 50;

/** The longest title, reason and note, in code points. */
export const TITLE_LIMIT = 120;
export const REASON_LIMIT = 1_000;

/** The most documents linked to one condition at once. */
export const LINK_LIMIT = 20;

/** The latest due day this API takes. */
export const LATEST_DUE = "2100-12-31";

/** A move of the status people may make, the permission it needs, and whether it needs a note saying why. */
export type ConditionMove = {
  from: ConditionStatus;
  to: ConditionStatus;
  permission: Extract<Permission, "conditions.manage" | "conditions.clear" | "conditions.waive">;
  needsNote: boolean;
};

/**
 * Every move people may make. A new condition starts open. The trigger of 0013_claim_conditions.sql holds the same list,
 * in the same order, which a test compares.
 */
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

/** The move from one status to another, or nothing when people may not make it. */
export const moveFor = (from: ConditionStatus, to: ConditionStatus): ConditionMove | undefined =>
  CONDITION_MOVES.find((move) => move.from === from && move.to === to);

/** A document linked to a condition as evidence, by the link that holds it. */
export type LinkedDocument = {
  /** The link's own id: a removal names it, so it never removes a newer link of the same document. */
  linkId: number;
  documentId: string;
  fileName: string;
  /** The name of the person who linked it. */
  linkedBy: string | null;
  /** The day it was linked, in UTC. */
  linkedOn: string;
  /** When the document was uploaded, as the document list gives it, and its size: they tell apart files of one name. */
  uploadedAt: string;
  sizeBytes: number;
};

/** A condition as the API gives it. People are named, never by email. */
export type Condition = {
  id: number;
  claimId: number;
  title: string;
  reason: string;
  blocking: boolean;
  /** One of `CONDITION_STATUSES` when this API wrote it. */
  status: string;
  /** The note of the latest move of the status, if it had one. */
  statusNote: string | null;
  ownerId: number | null;
  /** The name of the person who chases it, or nothing while nobody does. */
  owner: string | null;
  dueOn: string | null;
  /** The name of the person who added it. */
  createdBy: string | null;
  /** The day it was added, in UTC. */
  createdOn: string;
  /** Counts its changes; a change names the one the person saw. */
  version: number;
  /** The library entry it started from, whose values were copied, or nothing for one typed by hand. */
  templateId: number | null;
  /** The documents linked to it now, oldest first. */
  documents: LinkedDocument[];
};

/** A person who may own a condition. */
export type ConditionOwner = { id: number; name: string; role: Role };

/** The conditions of a claim, and the people who may own one, for a person who may change them. */
export type ConditionList = { data: Condition[]; owners: ConditionOwner[] };

export type NewCondition = { title: string; reason: string; blocking: boolean; ownerId: number | null; dueOn: string | null; templateId: number | null };

/** A change of the owner or the due day: only those that are sent, null for none. */
export type ConditionChange = { ownerId?: number | null; dueOn?: string | null };

/** The library is needed only to say why an add from one of its entries was refused. */
export type ConditionParts = { find: FindOrganisation; claims: ClaimStore; conditions: ConditionStore; templates?: TemplateStore | undefined };

const STATUS_MESSAGE = "Choose one of: open, received, cleared, waived.";
const RELOAD = "Reload the claim and try again.";

const MESSAGES = {
  title: `Give the condition a title of 1 to ${TITLE_LIMIT} characters.`,
  reason: "Say why it is needed in 1 to 1,000 characters.",
  blocking: "Say whether the condition holds up the approval.",
  ownerId: "Choose an owner from the list, or nobody.",
  dueOn: `Choose a due date from today to ${LATEST_DUE}, or none.`,
  templateId: "Choose an entry of the library, or none.",
  version: RELOAD,
  status: STATUS_MESSAGE,
  currentStatus: STATUS_MESSAGE,
  note: "Keep the note to 1,000 characters.",
} as const;
type Field = keyof typeof MESSAGES;

const isField = (name: unknown): name is Field => typeof name === "string" && Object.hasOwn(MESSAGES, name);

const badInput = (field?: Field, message?: string): ErrorAnswer =>
  field === undefined ? apiError("bad_request", message === undefined ? {} : { message }) : apiError("bad_request", { field, message: message ?? MESSAGES[field] });

/**
 * The answer for what Zod refused: no field for a key of another name, else the first named input with its own message,
 * or the null-character message when that was the problem.
 */
function refused(error: z.ZodError): ErrorAnswer {
  if (error.issues.some((issue) => issue.code === "unrecognized_keys")) return badInput();
  const issue = error.issues[0];
  const [name] = issue?.path ?? [];
  if (!isField(name)) return badInput();
  return badInput(name, issue?.message === NULL_CHARACTER ? NULL_CHARACTER : undefined);
}

/** Trimmed text of 1 to `most` code points, as PostgreSQL's char_length counts them, so an emoji is one. */
export const text = (most: number) =>
  z
    .string()
    .trim()
    .refine((value) => {
      const length = [...value].length;
      return length >= 1 && length <= most;
    })
    .refine(withoutNull, NULL_CHARACTER);

const personId = z.int().min(1).max(LARGEST_ID).nullable();
const version = z.int().min(1).max(LARGEST_ID);
const dueOn = z.iso.date().nullable();
// Trimmed and counted in code points; one of only spaces is no note.
const note = z
  .string()
  .trim()
  .refine((value) => [...value].length <= NOTE_LIMIT)
  .refine(withoutNull, NULL_CHARACTER);
const status = z.enum(CONDITION_STATUSES);

// Strict, so a field of another name is refused rather than dropped without a word.
const newConditionBody = z.strictObject({
  title: text(TITLE_LIMIT),
  reason: text(REASON_LIMIT),
  blocking: z.boolean(),
  ownerId: personId.optional(),
  dueOn: dueOn.optional(),
  templateId: z.int().min(1).max(LARGEST_ID).optional(),
});

const changeBody = z.strictObject({ version, ownerId: personId.optional(), dueOn: dueOn.optional() });

const moveBody = z.strictObject({ status, currentStatus: status, version, note: note.optional() });

const linkBody = z.strictObject({ documentId: z.uuid() });

/** A due day from today to the latest one, or none. */
const dueInRange = (day: string | null | undefined, today: string) => day === undefined || day === null || (day >= today && day <= LATEST_DUE);

/** The body of a new condition, checked. Text is trimmed; the due day cannot be before today. */
export function readNewCondition(body: unknown, today: string): { ok: true; condition: NewCondition } | { ok: false; answer: ErrorAnswer } {
  const parsed = newConditionBody.safeParse(body);
  if (!parsed.success) return { ok: false, answer: refused(parsed.error) };
  const { title, reason, blocking, ownerId = null, dueOn: due = null, templateId = null } = parsed.data;
  if (!dueInRange(due, today)) return { ok: false, answer: badInput("dueOn") };
  return { ok: true, condition: { title, reason, blocking, ownerId, dueOn: due, templateId } };
}

/** The body of a change of the owner or the due day, checked: at least one of them, with the version the person saw. */
export function readConditionChange(body: unknown, today: string): { ok: true; version: number; change: ConditionChange } | { ok: false; answer: ErrorAnswer } {
  const parsed = changeBody.safeParse(body);
  if (!parsed.success) return { ok: false, answer: refused(parsed.error) };
  const change: ConditionChange = {};
  if (parsed.data.ownerId !== undefined) change.ownerId = parsed.data.ownerId;
  if (parsed.data.dueOn !== undefined) change.dueOn = parsed.data.dueOn;
  if (Object.keys(change).length === 0) return { ok: false, answer: badInput(undefined, "Change the owner or the due date.") };
  if (!dueInRange(change.dueOn, today)) return { ok: false, answer: badInput("dueOn") };
  return { ok: true, version: parsed.data.version, change };
}

/** The body of a move of the status, checked: where to, from the status and version the person saw, and its note. */
export function readConditionMove(
  body: unknown,
): { ok: true; move: ConditionMove; version: number; note: string | null } | { ok: false; answer: ErrorAnswer } {
  const parsed = moveBody.safeParse(body);
  if (!parsed.success) return { ok: false, answer: refused(parsed.error) };
  const { status: to, currentStatus: from } = parsed.data;
  if (to === from) return { ok: false, answer: badInput("status", "The condition already has this status.") };
  const move = moveFor(from, to);
  if (move === undefined) return { ok: false, answer: apiError("condition_move_not_allowed", { field: "status" }) };
  const written = parsed.data.note || null;
  if (move.needsNote && written === null) return { ok: false, answer: badInput("note", "Say why the condition is waived.") };
  return { ok: true, move, version: parsed.data.version, note: written };
}

/**
 * The body of a link, checked: the id of a document, in lowercase, as the database writes a uuid as text. So the store
 * and the comparison with the links already there never miss a document sent in capitals.
 */
export function readLink(body: unknown): { ok: true; documentId: string } | { ok: false; answer: ErrorAnswer } {
  const parsed = linkBody.safeParse(body);
  if (parsed.success) return { ok: true, documentId: parsed.data.documentId.toLowerCase() };
  if (parsed.error.issues.some((issue) => issue.code === "unrecognized_keys")) return { ok: false, answer: badInput() };
  return { ok: false, answer: apiError("bad_request", { field: "documentId", message: "Choose a document of this claim." }) };
}

const todayOf = (now: () => Date) => now().toISOString().slice(0, 10);

/**
 * The conditions of a claim of the organisation, in the order they were added. The people who may own one go only to a
 * person who may change conditions, so a role that only views never gets a list of the staff.
 */
export async function answerConditionList(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  { find, claims, conditions }: ConditionParts,
): Promise<Answer<ConditionList>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined || (await claims.find(checked.id, id)) === undefined) return apiError("not_found");
  const data = await conditions.list(checked.id, id);
  const owners = can(checked.role, "conditions.manage") ? await conditions.owners(checked.id, rolesWith("conditions.manage")) : [];
  return { status: 200, body: { data, owners } };
}

/** Whether the person may own a condition of the organisation. */
const isOwner = async (conditions: ConditionStore, organisationId: number, ownerId: number) =>
  (await conditions.owners(organisationId, rolesWith("conditions.manage"))).some((owner) => owner.id === ownerId);

/**
 * Adds a condition, open, to an undecided claim of the organisation, by the signed-in person, from an active entry of
 * the organisation's library when one is named. It is added first; only when nothing was added are the reasons looked
 * up, in this order: no such claim, a decided claim, a claim with the most conditions, an owner who may not own one, an
 * entry that is not an active one of the organisation, and a person removed or without the permission a moment ago.
 */
export async function answerConditionAdding(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  body: unknown,
  { find, claims, conditions, templates }: ConditionParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Condition>> {
  const checked = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readNewCondition(body, todayOf(now));
  if (!read.ok) return read.answer;
  const roles = rolesWith("conditions.manage");
  const added = await conditions.add(checked.id, id, read.condition, email, roles, roles, { kind: "person", personId: checked.personId });
  if (added !== undefined) return { status: 201, body: added };
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if ((await conditions.list(checked.id, id)).length >= CONDITION_LIMIT) return apiError("too_many_conditions");
  const { ownerId } = read.condition;
  if (ownerId !== null && !(await isOwner(conditions, checked.id, ownerId))) return apiError("unknown_condition_owner", { field: "ownerId" });
  const { templateId } = read.condition;
  if (templateId !== null && (await templates?.find(checked.id, templateId))?.active !== true) return apiError("unknown_template");
  const again = await checkOrganisation(email, organisationId, find, "conditions.manage");
  return again.ok ? apiError("no_organisation") : again.answer;
}

/** Whether every value sent is the one the condition holds already. */
const sameAsStored = (change: ConditionChange, condition: Condition) =>
  (change.ownerId === undefined || change.ownerId === condition.ownerId) && (change.dueOn === undefined || change.dueOn === condition.dueOn);

/**
 * Changes the owner or the due day of a condition of an undecided claim, while its version is still the one the
 * signed-in person saw. Only when nothing changed are the reasons looked up, in this order: no such condition on that
 * claim, a decided claim, another version, an owner who may not own one, nothing to change, and a person removed or
 * without the permission a moment ago.
 */
export async function answerConditionChange(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  conditionId: unknown,
  body: unknown,
  { find, claims, conditions }: ConditionParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Condition>> {
  const checked = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const condition = readId(conditionId);
  if (id === undefined || condition === undefined) return apiError("not_found");
  const read = readConditionChange(body, todayOf(now));
  if (!read.ok) return read.answer;
  const roles = rolesWith("conditions.manage");
  const actor = { kind: "person" as const, personId: checked.personId };
  const changed = await conditions.change(checked.id, id, condition, read.change, read.version, email, roles, roles, actor);
  if (changed !== undefined) return { status: 200, body: changed };
  const stored = await conditions.find(checked.id, id, condition);
  if (stored === undefined) return apiError("not_found");
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (stored.version !== read.version) return apiError("condition_changed");
  const { ownerId } = read.change;
  if (ownerId !== undefined && ownerId !== null && !(await isOwner(conditions, checked.id, ownerId))) return apiError("unknown_condition_owner", { field: "ownerId" });
  // The membership and role are read again, so someone removed or without the permission a moment ago never sees the
  // condition, not even when there was nothing to change.
  const again = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!again.ok) return again.answer;
  if (sameAsStored(read.change, stored)) return { status: 200, body: stored };
  return apiError("condition_changed");
}

/**
 * Moves the status of a condition of an undecided claim, while its status and version are still the ones the
 * signed-in person saw, when the person's role has the permission of that move. Only when nothing changed are the
 * reasons looked up, in this order: no such condition on that claim, a decided claim, another status or version, and a
 * person removed or without the permission a moment ago.
 */
export async function answerConditionMove(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  conditionId: unknown,
  body: unknown,
  { find, claims, conditions }: ConditionParts,
): Promise<Answer<Condition>> {
  const checked = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const condition = readId(conditionId);
  if (id === undefined || condition === undefined) return apiError("not_found");
  const read = readConditionMove(body);
  if (!read.ok) return read.answer;
  const { move, version: seen, note: written } = read;
  if (!can(checked.role, move.permission)) return apiError("not_permitted");
  const actor = { kind: "person" as const, personId: checked.personId };
  const moved = await conditions.move(checked.id, id, condition, move, seen, written, email, rolesWith(move.permission), actor);
  if (moved !== undefined) return { status: 200, body: moved };
  const stored = await conditions.find(checked.id, id, condition);
  if (stored === undefined) return apiError("not_found");
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (stored.version !== seen || stored.status !== move.from) return apiError("condition_changed");
  const again = await checkOrganisation(email, organisationId, find, move.permission);
  if (!again.ok) return again.answer;
  // Still allowed, so the condition moved away and back while this move waited.
  return apiError("condition_changed");
}

/**
 * Links a document of the claim to one of its conditions, by the signed-in person, while the condition is open or
 * received and the claim undecided. The database moves an open condition to received in the same transaction. It is
 * linked first; only when nothing was linked are the reasons looked up, in this order: no such condition on that claim,
 * a decided claim, a condition cleared or waived, a document not of this claim, a document linked already (answered
 * 200 with the condition), a condition with the most links, and a person removed or without the permission a moment ago.
 */
export async function answerLinking(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  conditionId: unknown,
  body: unknown,
  { find, claims, conditions }: ConditionParts,
): Promise<Answer<Condition>> {
  const checked = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const condition = readId(conditionId);
  if (id === undefined || condition === undefined) return apiError("not_found");
  const read = readLink(body);
  if (!read.ok) return read.answer;
  const actor = { kind: "person" as const, personId: checked.personId };
  const linked = await conditions.link(checked.id, id, condition, read.documentId, email, rolesWith("conditions.manage"), actor);
  if (linked !== undefined) return { status: 201, body: linked };
  const stored = await conditions.find(checked.id, id, condition);
  if (stored === undefined) return apiError("not_found");
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (!OPEN_STATUSES.some((open) => open === stored.status)) return apiError("condition_changed");
  if (!(await conditions.hasDocument(checked.id, id, read.documentId))) return apiError("unknown_document", { field: "documentId" });
  // The membership and role are read again, so someone removed or without the permission a moment ago never sees the
  // condition, not even when the document was linked already.
  if (stored.documents.some((document) => document.documentId === read.documentId)) {
    const again = await checkOrganisation(email, organisationId, find, "conditions.manage");
    return again.ok ? { status: 200, body: stored } : again.answer;
  }
  if (stored.documents.length >= LINK_LIMIT) return apiError("too_many_links");
  const again = await checkOrganisation(email, organisationId, find, "conditions.manage");
  return again.ok ? apiError("no_organisation") : again.answer;
}

/**
 * Removes one link of a document from a condition, named by its id inside the organisation, claim and condition of the
 * address, by the signed-in person, while the condition is open or received and the claim undecided. The link stays,
 * marked removed, and the status stays as it is. Only when nothing was removed are the reasons looked up, in this order:
 * no such condition on that claim, no link of that id on that condition, a decided claim, a condition cleared or
 * waived, a link removed already (answered 200 with the condition), and a person removed or without the permission a
 * moment ago.
 */
export async function answerUnlinking(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  conditionId: unknown,
  linkId: unknown,
  { find, claims, conditions }: ConditionParts,
): Promise<Answer<Condition>> {
  const checked = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  const condition = readId(conditionId);
  const link = readId(linkId);
  if (id === undefined || condition === undefined || link === undefined) return apiError("not_found");
  const actor = { kind: "person" as const, personId: checked.personId };
  const unlinked = await conditions.unlink(checked.id, id, condition, link, email, rolesWith("conditions.manage"), actor);
  if (unlinked !== undefined) return { status: 200, body: unlinked };
  const stored = await conditions.find(checked.id, id, condition);
  if (stored === undefined) return apiError("not_found");
  const found = await conditions.findLink(checked.id, id, condition, link);
  if (found === undefined) return apiError("not_found");
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (!OPEN_STATUSES.some((open) => open === stored.status)) return apiError("condition_changed");
  const again = await checkOrganisation(email, organisationId, find, "conditions.manage");
  if (!again.ok) return again.answer;
  return found.removed ? { status: 200, body: stored } : apiError("no_organisation");
}
