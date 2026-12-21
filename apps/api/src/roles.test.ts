import { describe, expect, it } from "vitest";
import { can, isRole, PERMISSIONS, permissionsOf, type Permission, type Role, ROLES } from "./roles.js";

/** The whole table, written out, so a change of the map shows here. */
const TABLE: [Role, Permission, boolean][] = [
  ["handler", "claims.view", true],
  ["handler", "claims.file", true],
  ["handler", "documents.upload", true],
  ["handler", "claims.decide", false],
  ["adjuster", "claims.view", true],
  ["adjuster", "claims.file", true],
  ["adjuster", "documents.upload", true],
  ["adjuster", "claims.decide", true],
  ["manager", "claims.view", true],
  ["manager", "claims.file", true],
  ["manager", "documents.upload", true],
  ["manager", "claims.decide", true],
  ["admin", "claims.view", true],
  ["admin", "claims.file", false],
  ["admin", "documents.upload", false],
  ["admin", "claims.decide", false],
];

describe("can", () => {
  it.each(TABLE)("%s with %s is %s", (role, permission, allowed) => {
    expect(can(role, permission)).toBe(allowed);
  });

  it("covers every role and permission in the table", () => {
    expect(TABLE).toHaveLength(ROLES.length * PERMISSIONS.length);
  });
});

describe("permissionsOf", () => {
  it.each([
    ["handler", ["claims.view", "claims.file", "documents.upload"]],
    ["adjuster", ["claims.view", "claims.file", "documents.upload", "claims.decide"]],
    ["manager", ["claims.view", "claims.file", "documents.upload", "claims.decide"]],
    ["admin", ["claims.view"]],
  ] as const)("gives the %s its permissions in order", (role, permissions) => {
    expect(permissionsOf(role)).toEqual(permissions);
  });

  it("gives every role claims.view, and the admin nothing else", () => {
    for (const role of ROLES) expect(permissionsOf(role)).toContain("claims.view");
    expect(permissionsOf("admin")).toEqual(["claims.view"]);
  });
});

describe("isRole", () => {
  it.each(ROLES)("accepts %s", (role) => {
    expect(isRole(role)).toBe(true);
  });

  it.each(["Manager", "", null, 1, undefined, "owner"])("refuses %j", (value) => {
    expect(isRole(value)).toBe(false);
  });
});
