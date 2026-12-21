/** The roles a person can have in their organisation, and what each one may do. Nothing else decides who may do what. */

export const ROLES = ["handler", "adjuster", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = ["claims.view", "claims.file", "documents.upload", "claims.decide"] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * What each role may do. The admin may view claims and their documents and works none of them, keeping that role
 * apart from the people who decide claims.
 */
const GRANTS: Record<Role, readonly Permission[]> = {
  handler: ["claims.view", "claims.file", "documents.upload"],
  adjuster: ["claims.view", "claims.file", "documents.upload", "claims.decide"],
  manager: ["claims.view", "claims.file", "documents.upload", "claims.decide"],
  admin: ["claims.view"],
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].includes(permission);
}

/** The permissions of the role, in the order of `PERMISSIONS`. */
export function permissionsOf(role: Role): Permission[] {
  return PERMISSIONS.filter((permission) => can(role, permission));
}
