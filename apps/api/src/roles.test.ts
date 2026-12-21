import { describe, expect, it } from "vitest";
import { can, isRole, PERMISSIONS, permissionsOf, type Permission, type Role, ROLES, rolesWith } from "./roles.js";

/** The whole table, written out, so a change of the map shows here. */
const TABLE: [Role, Permission, boolean][] = [
  ["handler", "claims.view", true],
  ["handler", "claims.file", true],
  ["handler", "claims.edit", true],
  ["handler", "documents.upload", true],
  ["handler", "claims.decide", false],
  ["handler", "claims.own", true],
  ["handler", "claims.assign", false],
  ["handler", "claims.stage", true],
  ["handler", "claims.close", false],
  ["adjuster", "claims.view", true],
  ["adjuster", "claims.file", true],
  ["adjuster", "claims.edit", true],
  ["adjuster", "documents.upload", true],
  ["adjuster", "claims.decide", true],
  ["adjuster", "claims.own", true],
  ["adjuster", "claims.assign", false],
  ["adjuster", "claims.stage", true],
  ["adjuster", "claims.close", false],
  ["manager", "claims.view", true],
  ["manager", "claims.file", true],
  ["manager", "claims.edit", true],
  ["manager", "documents.upload", true],
  ["manager", "claims.decide", true],
  ["manager", "claims.own", false],
  ["manager", "claims.assign", true],
  ["manager", "claims.stage", true],
  ["manager", "claims.close", true],
  ["admin", "claims.view", true],
  ["admin", "claims.file", false],
  ["admin", "claims.edit", false],
  ["admin", "documents.upload", false],
  ["admin", "claims.decide", false],
  ["admin", "claims.own", false],
  ["admin", "claims.assign", false],
  ["admin", "claims.stage", false],
  ["admin", "claims.close", false],
];

describe("can", () => {
  it.each(TABLE)("%s with %s is %s", (role, permission, allowed) => {
    expect(can(role, permission)).toBe(allowed);
  });

  it("covers every role and permission in the table", () => {
    expect(TABLE).toHaveLength(36);
    expect(TABLE).toHaveLength(ROLES.length * PERMISSIONS.length);
  });
});

describe("permissionsOf", () => {
  it.each([
    ["handler", ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.own", "claims.stage"]],
    ["adjuster", ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.decide", "claims.own", "claims.stage"]],
    ["manager", ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.decide", "claims.assign", "claims.stage", "claims.close"]],
    ["admin", ["claims.view"]],
  ] as const)("gives the %s its permissions in order", (role, permissions) => {
    expect(permissionsOf(role)).toEqual(permissions);
  });

  it("gives every role claims.view, and the admin nothing else", () => {
    for (const role of ROLES) expect(permissionsOf(role)).toContain("claims.view");
    expect(permissionsOf("admin")).toEqual(["claims.view"]);
  });
});

describe("rolesWith", () => {
  it("gives the roles that may own claims, and those that may assign them, in the order of the roles", () => {
    expect(rolesWith("claims.own")).toEqual(["handler", "adjuster"]);
    expect(rolesWith("claims.assign")).toEqual(["manager"]);
    expect(rolesWith("claims.view")).toEqual([...ROLES]);
  });

  it("gives the roles that may correct the incident details: handler, adjuster and manager, never the admin", () => {
    expect(rolesWith("claims.edit")).toEqual(["handler", "adjuster", "manager"]);
  });

  it("gives the roles that may move a stage before the decision, and the manager alone after it", () => {
    expect(rolesWith("claims.stage")).toEqual(["handler", "adjuster", "manager"]);
    expect(rolesWith("claims.close")).toEqual(["manager"]);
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
