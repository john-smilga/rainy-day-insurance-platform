import { z } from "zod";
import type { Answer, Assignment, Claim, ClaimParts, Owner } from "./claims.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { rolesWith } from "./roles.js";

const RELOAD = "Reload the claim and try again.";

const personId = z.int().min(1).max(LARGEST_ID).nullable();

// Strict, so a field of another name, such as an owner named by email, is refused rather than dropped without a word.
// Both ids are needed: the new owner, or null for nobody, and the owner the person saw, or null for nobody.
const assignmentBody = z.strictObject({ ownerId: personId, currentOwnerId: personId });

const takeBody = z.strictObject({});

const badInput = (field?: string, message = RELOAD): ErrorAnswer => apiError("bad_request", field === undefined ? {} : { field, message });

/** The body of an assignment, checked. */
export function readAssignment(body: unknown): { ok: true; assignment: Assignment } | { ok: false; answer: ErrorAnswer } {
  const parsed = assignmentBody.safeParse(body);
  if (!parsed.success) {
    const [name] = parsed.error.issues[0]?.path ?? [];
    const unknownField = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    return { ok: false, answer: badInput(unknownField || typeof name !== "string" ? undefined : name) };
  }
  const { ownerId, currentOwnerId } = parsed.data;
  if (ownerId === currentOwnerId) return { ok: false, answer: badInput("ownerId", "This person already owns the claim.") };
  return { ok: true, assignment: { ownerId, currentOwnerId } };
}

/** The body of a take: none, or an empty object. */
export function readTakeBody(body: unknown): { ok: true } | { ok: false; answer: ErrorAnswer } {
  return takeBody.safeParse(body ?? {}).success ? { ok: true } : { ok: false, answer: badInput() };
}

/** The people of the organisation who may own claims, for a person who may assign them. No emails. */
export async function answerOwnerList(email: string, organisationId: unknown, { find, store }: ClaimParts): Promise<Answer<{ data: Owner[] }>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.assign");
  if (!checked.ok) return checked.answer;
  return { status: 200, body: { data: await store.owners(checked.id, rolesWith("claims.own")) } };
}

/**
 * Makes the signed-in person the owner of a claim nobody owns. A claim someone owns already answers 409, as does the
 * second of two takes at once.
 */
export async function answerTaking(email: string, organisationId: unknown, claimId: unknown, body: unknown, { find, store }: ClaimParts): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.own");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readTakeBody(body);
  if (!read.ok) return read.answer;
  const taken = await store.take(checked.id, id, email, rolesWith("claims.own"), { kind: "person", personId: checked.personId });
  if (taken !== undefined) return { status: 200, body: taken };
  // Nothing changed: tell a claim that is not there from one someone owns already.
  const claim = await store.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (claim.ownerId !== null) return apiError("owner_changed");
  // Still unassigned, so the person was not found with a role that owns claims, as when removed a moment ago.
  return apiError("no_organisation");
}

/**
 * Gives a claim of the organisation to a person who may own claims, or to nobody, while its owner is still the one the
 * signed-in person saw. The change is made first; only when it changed nothing are the reasons looked up, so a missing
 * claim and a changed owner always come before an unknown new owner.
 */
export async function answerAssignment(email: string, organisationId: unknown, claimId: unknown, body: unknown, { find, store }: ClaimParts): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.assign");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readAssignment(body);
  if (!read.ok) return read.answer;
  const { assignment } = read;
  const roles = rolesWith("claims.own");
  const assigned = await store.assign(checked.id, id, assignment, email, roles, { kind: "person", personId: checked.personId });
  if (assigned !== undefined) return { status: 200, body: assigned };
  const claim = await store.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (claim.ownerId !== assignment.currentOwnerId) return apiError("owner_changed");
  if (assignment.ownerId !== null && (await store.findOwner(checked.id, assignment.ownerId, roles)) === undefined) {
    return apiError("unknown_owner", { field: "ownerId" });
  }
  // The claim and the new owner are as expected, so the person was not found in the organisation any more.
  return apiError("no_organisation");
}
