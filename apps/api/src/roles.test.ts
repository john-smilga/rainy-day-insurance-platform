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
  ["handler", "conditions.manage", true],
  ["handler", "conditions.clear", false],
  ["handler", "conditions.waive", false],
  ["handler", "library.manage", false],
  ["handler", "notes.add", true],
  ["adjuster", "claims.view", true],
  ["adjuster", "claims.file", true],
  ["adjuster", "claims.edit", true],
  ["adjuster", "documents.upload", true],
  ["adjuster", "claims.decide", true],
  ["adjuster", "claims.own", true],
  ["adjuster", "claims.assign", false],
  ["adjuster", "claims.stage", true],
  ["adjuster", "claims.close", false],
  ["adjuster", "conditions.manage", true],
  ["adjuster", "conditions.clear", true],
  ["adjuster", "conditions.waive", false],
  ["adjuster", "library.manage", false],
  ["adjuster", "notes.add", true],
  ["manager", "claims.view", true],
  ["manager", "claims.file", true],
  ["manager", "claims.edit", true],
  ["manager", "documents.upload", true],
  ["manager", "claims.decide", true],
  ["manager", "claims.own", false],
  ["manager", "claims.assign", true],
  ["manager", "claims.stage", true],
  ["manager", "claims.close", true],
  ["manager", "conditions.manage", true],
  ["manager", "conditions.clear", true],
  ["manager", "conditions.waive", true],
  ["manager", "library.manage", true],
  ["manager", "notes.add", true],
  ["admin", "claims.view", true],
  ["admin", "claims.file", false],
  ["admin", "claims.edit", false],
  ["admin", "documents.upload", false],
  ["admin", "claims.decide", false],
  ["admin", "claims.own", false],
  ["admin", "claims.assign", false],
  ["admin", "claims.stage", false],
  ["admin", "claims.close", false],
  ["admin", "conditions.manage", false],
  ["admin", "conditions.clear", false],
  ["admin", "conditions.waive", false],
  ["admin", "library.manage", true],
  ["admin", "notes.add", false],
];

describe("can", () => {
  it.each(TABLE)("%s with %s is %s", (role, permission, allowed) => {
    expect(can(role, permission)).toBe(allowed);
  });

  it("covers every role and permission in the table", () => {
    expect(TABLE).toHaveLength(56);
    expect(TABLE).toHaveLength(ROLES.length * PERMISSIONS.length);
  });
});

describe("permissionsOf", () => {
  it.each([
    ["handler", ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.own", "claims.stage", "conditions.manage", "notes.add"]],
    [
      "adjuster",
      ["claims.view", "claims.file", "claims.edit", "documents.upload", "claims.decide", "claims.own", "claims.stage", "conditions.manage", "conditions.clear", "notes.add"],
    ],
    [
      "manager",
      [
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
    ],
    ["admin", ["claims.view", "library.manage"]],
  ] as const)("gives the %s its permissions in order", (role, permissions) => {
    expect(permissionsOf(role)).toEqual(permissions);
  });

  it("gives every role claims.view, and the admin nothing else but the library", () => {
    for (const role of ROLES) expect(permissionsOf(role)).toContain("claims.view");
    expect(permissionsOf("admin")).toEqual(["claims.view", "library.manage"]);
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

describe("conditions", () => {
  it("lets the handler, adjuster and manager manage them, the adjuster and manager clear them, and the manager alone waive them", () => {
    expect(rolesWith("conditions.manage")).toEqual(["handler", "adjuster", "manager"]);
    expect(rolesWith("conditions.clear")).toEqual(["adjuster", "manager"]);
    expect(rolesWith("conditions.waive")).toEqual(["manager"]);
  });

  it("gives every role that waives the right to clear, and every role that clears the right to manage", () => {
    for (const role of ROLES) {
      if (can(role, "conditions.waive")) expect(can(role, "conditions.clear")).toBe(true);
      if (can(role, "conditions.clear")) expect(can(role, "conditions.manage")).toBe(true);
    }
  });
});

describe("the library", () => {
  it("is kept by the manager and the admin, never by who only picks from it", () => {
    expect(rolesWith("library.manage")).toEqual(["manager", "admin"]);
  });
});

describe("notes", () => {
  it("are added by the handler, adjuster and manager, the staff who work claims, never by the admin", () => {
    expect(rolesWith("notes.add")).toEqual(["handler", "adjuster", "manager"]);
    expect(can("admin", "notes.add")).toBe(false);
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
