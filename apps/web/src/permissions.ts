import type { Claim } from "./claims";
import type { Permission, Role, Session } from "./session";

/**
 * Whether the signed-in person may do this, as the API's list of their permissions says. An older API sends no list
 * and has no roles, so everything shows as before. The API checks again either way.
 */
export function allows(session: Session, permission: Permission): boolean {
  if (session.kind !== "signed-in") return false;
  return session.permissions === undefined || session.permissions.includes(permission);
}

/** Whether the signed-in person filed this claim. Unknown, as with an older API, counts as not. */
export function isOwnClaim(session: Session, claim: Pick<Claim, "filedById">): boolean {
  if (session.kind !== "signed-in") return false;
  const { personId } = session;
  return typeof claim.filedById === "number" && typeof personId === "number" && claim.filedById === personId;
}

export const ROLE_LABELS: Record<Role, string> = {
  handler: "Claims handler",
  adjuster: "Adjuster",
  manager: "Claims manager",
  admin: "Organisation admin",
};
