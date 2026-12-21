// The change of a claim's incident facts. The organisation comes from the address, the person and their role from the
// session, and the statement itself checks the version and the status, so an edit made on facts someone changed since,
// or on a claim decided since, changes nothing.

import { z } from "zod";
import { type Answer, badInput, type Claim, type ClaimParts, type DetailsChange, incidentFields, refusal, UNDECIDED } from "./claims.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { rolesWith } from "./roles.js";

// Strict, so a field of another name is refused rather than dropped without a word. Every fact is optional, but at
// least one must be there, and none may be null.
const detailsBody = z.strictObject({
  detailsVersion: z.int().min(1).max(LARGEST_ID),
  incidentOn: incidentFields.incidentOn.optional(),
  incidentPlace: incidentFields.incidentPlace.optional(),
  cause: incidentFields.cause.optional(),
});

export type DetailsRequest = { version: number; change: DetailsChange };

/** The body of an edit, checked. The day of the loss cannot be after today. Text is trimmed. */
export function readDetailsChange(body: unknown, today: string): { ok: true; request: DetailsRequest } | { ok: false; answer: ErrorAnswer } {
  const parsed = detailsBody.safeParse(body);
  if (!parsed.success) {
    const unknownField = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    return { ok: false, answer: unknownField ? badInput(undefined) : refusal(parsed.error) };
  }
  const { detailsVersion, ...facts } = parsed.data;
  const change: DetailsChange = {};
  if (facts.incidentOn !== undefined) change.incidentOn = facts.incidentOn;
  if (facts.incidentPlace !== undefined) change.incidentPlace = facts.incidentPlace;
  if (facts.cause !== undefined) change.cause = facts.cause;
  if (Object.keys(change).length === 0) return { ok: false, answer: badInput(undefined, "Change at least one of the incident details.") };
  if (change.incidentOn !== undefined && change.incidentOn > today) return { ok: false, answer: badInput("incidentOn") };
  return { ok: true, request: { version: detailsVersion, change } };
}

/** Whether every fact sent is the one the claim holds already. */
const sameAsStored = (change: DetailsChange, claim: Claim) =>
  (change.incidentOn === undefined || change.incidentOn === claim.incidentOn) &&
  (change.incidentPlace === undefined || change.incidentPlace === claim.incidentPlace) &&
  (change.cause === undefined || change.cause === claim.cause);

/**
 * Corrects the incident facts of an undecided claim of the organisation, while their version is still the one the
 * signed-in person saw. The change is made first; only when it changed nothing are the reasons looked up, in this
 * order: no such claim, a decided claim, another version, a day after the report day, and nothing to change.
 */
export async function answerDetailsChange(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  body: unknown,
  { find, store }: ClaimParts,
  now: () => Date = () => new Date(),
): Promise<Answer<Claim>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.edit");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readDetailsChange(body, now().toISOString().slice(0, 10));
  if (!read.ok) return read.answer;
  const { version, change } = read.request;
  const edited = await store.editDetails(checked.id, id, change, version, email, rolesWith("claims.edit"), { kind: "person", personId: checked.personId });
  if (edited !== undefined) return { status: 200, body: edited };
  const claim = await store.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  if (!UNDECIDED.includes(claim.status)) return apiError("already_decided");
  if (claim.detailsVersion !== version) return apiError("details_changed");
  if (change.incidentOn !== undefined && change.incidentOn > claim.reportedOn) {
    return badInput("incidentOn", `Enter a day on or before the day the claim was reported, ${claim.reportedOn}.`);
  }
  if (sameAsStored(change, claim)) {
    // Nothing to change, which is fine only for a person who may still change it: their membership and role are read
    // again, so someone removed or without the permission a moment ago never sees the claim.
    const again = await checkOrganisation(email, organisationId, find, "claims.edit");
    return again.ok ? { status: 200, body: claim } : again.answer;
  }
  // The claim is as expected, so the person was not found with a role that may edit, as when removed a moment ago.
  return apiError("no_organisation");
}
