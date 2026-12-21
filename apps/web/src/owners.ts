import { api } from "./api";
import { bodyOf, type Claim, isClaim, type Outcome, readApiError } from "./claims";

/** A person of the organisation who may own claims. The API names their role, which this app only shows. */
export type Owner = { id: number; name: string; role: string };

const TIMEOUT_MS = 8_000;

const organisationAddress = (organisationId: number) => `/api/v1/organisations/${organisationId}`;

function isOwner(value: unknown): value is Owner {
  if (typeof value !== "object" || value === null || !("id" in value) || !("name" in value) || !("role" in value)) return false;
  const { id, name, role } = value;
  return typeof id === "number" && Number.isInteger(id) && id > 0 && typeof name === "string" && typeof role === "string";
}

/** The people a manager may give a claim to. Anything that is not a list of them is a failure. */
export async function loadOwners(organisationId: number, signal: AbortSignal): Promise<Outcome<Owner[]>> {
  try {
    const response = await api(`${organisationAddress(organisationId)}/claim-owners`, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body = await bodyOf(response);
    const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
    if (response.ok && Array.isArray(data) && data.every(isOwner)) return { kind: "loaded", value: data };
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/**
 * What a change of owner came to. "owner-changed" is someone who changed the owner first. "not-available" is any 404:
 * the claim was just loaded, so a 404 is an API without owners, such as an older one. "unknown-owner" is a chosen
 * person who may no longer own claims, as after a change of role. "unconfirmed" is an answer that
 * never came, or one that is no clear refusal, such as a server error: the change may have been made.
 */
export type OwnerResult =
  | { kind: "assigned"; claim: Claim }
  | { kind: "owner-changed" }
  | { kind: "unknown-owner"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const OWNER_CHANGED = "Someone changed the owner of this claim first. It now shows who owns it.";
export const OWNERS_NOT_AVAILABLE = "Owners are not available yet.";
export const OWNER_UNCONFIRMED = "We could not confirm the change of owner. Reload the page to see who owns the claim.";

/** Sends a change of owner. Only the claim asked about, with the owner asked for, confirms it. */
async function changeOwner(organisationId: number, claimId: number, action: "take" | "assign", body: object, expectedOwnerId: number | null | undefined): Promise<OwnerResult> {
  let response: Response;
  try {
    response = await api(`${organisationAddress(organisationId)}/claims/${claimId}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have made the change all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  if (response.ok) {
    const confirmed = isClaim(answer) && answer.id === claimId && expectedOwnerId !== undefined && answer.ownerId === expectedOwnerId;
    return confirmed ? { kind: "assigned", claim: answer } : { kind: "unconfirmed" };
  }
  if (response.status === 404) return { kind: "not-available" };
  if (response.status === 409) return { kind: "owner-changed" };
  // Only these are clear refusals. Any other answer says nothing about whether the change was made.
  if (![400, 403, 422].includes(response.status)) return { kind: "unconfirmed" };
  const error = readApiError(answer);
  const message = error?.message ?? "The change of owner was not accepted.";
  return response.status === 422 && error?.code === "unknown_owner" ? { kind: "unknown-owner", message } : { kind: "refused", message };
}

/** Makes the signed-in person, with this id, the owner of a claim nobody owns. */
export function takeClaim(organisationId: number, claimId: number, personId: number | null | undefined): Promise<OwnerResult> {
  // Without a known id, no answer can show that this person became the owner.
  return changeOwner(organisationId, claimId, "take", {}, personId ?? undefined);
}

/** Gives a claim to another owner, or to nobody, while its owner is still the one that was seen. */
export function assignClaim(organisationId: number, claimId: number, ownerId: number | null, currentOwnerId: number | null): Promise<OwnerResult> {
  return changeOwner(organisationId, claimId, "assign", { ownerId, currentOwnerId }, ownerId);
}
