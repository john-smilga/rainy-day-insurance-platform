/** The roles a person can have in their organisation, and what each one may do. Nothing else decides who may do what. */

export const ROLES = ["handler", "adjuster", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

/**
 * `claims.edit`: may correct the incident facts of a claim that is not decided yet. `claims.own`: may be a claim's
 * owner, and may take a claim nobody owns. `claims.assign`: may give any claim of the organisation to anyone who may
 * own claims, take it away again, and list those people. `claims.stage`: may move a claim's stage before its decision.
 * `claims.close`: may move a decided claim on, to paying or to closed. `conditions.manage`: may add a condition to an
 * undecided claim, change its owner or due day, mark it received and send a received one back to open.
 * `conditions.clear`: may clear an open or received condition and reopen a cleared one. `conditions.waive`: may waive
 * an open or received condition, with a note, and reopen a waived one. A role with `conditions.waive` has
 * `conditions.clear`, and one with `conditions.clear` has `conditions.manage`. `library.manage`: may add entries to the
 * organisation's library of standard conditions, change them and turn them off or on again; everyone who views claims
 * may read the library. `notes.add`: may add a staff note to any claim of the organisation, decided ones too, and
 * correct any earlier note of it with a later one; everyone who views claims may read the notes, and nobody changes one.
 */
export const PERMISSIONS = [
  "claims.view",
  "claims.file",
  "claims.edit",
  "documents.upload",
  "claims.decide",
  "claims.own",
  "claims.assign",
  "claims.stage",
  "claims.close",
  "conditions.manage",
  "conditions.clear",
  "conditions.waive",
  "library.manage",
  "notes.add",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * What each role may do. The admin may view claims and their documents and works none of them, keeping that role
 * apart from the people who decide claims; the admin keeps the organisation's settings, such as its library.
 */
const GRANTS: Record<Role, readonly Permission[]> = {
  handler: ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.own", "claims.stage", "conditions.manage", "notes.add"],
  adjuster: [
    "claims.view",
    "claims.file",
    "claims.edit",
    "documents.upload",
    "claims.decide",
    "claims.own",
    "claims.stage",
    "conditions.manage",
    "conditions.clear",
    "notes.add",
  ],
  manager: [
    "claims.view",
    "claims.file",
    "claims.edit",
    "documents.upload",
    "claims.decide",
    "claims.assign",
    "claims.stage",
    "claims.close",
    "conditions.manage",
    "conditions.clear",
    "conditions.waive",
    "library.manage",
    "notes.add",
  ],
  admin: ["claims.view", "library.manage"],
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

/** The roles that have the permission, in the order of `ROLES`. */
export function rolesWith(permission: Permission): Role[] {
  return ROLES.filter((role) => can(role, permission));
}
