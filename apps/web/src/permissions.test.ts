import { describe, expect, it } from "vitest";
import { allows, isOwnClaim, ROLE_LABELS } from "./permissions";
import type { Session } from "./session";

const older: Session = { kind: "signed-in", name: "Riley Example", email: "riley@example.com", organisation: { id: 2, name: "Puddle Mutual" } };
const handler: Session = { ...older, role: "handler", permissions: ["claims.view", "claims.file", "documents.upload"], personId: 6 };

describe("allows", () => {
  it("follows the API's list of permissions", () => {
    expect(allows(handler, "claims.file")).toBe(true);
    expect(allows(handler, "claims.decide")).toBe(false);
    expect(allows({ ...handler, permissions: [] }, "claims.view")).toBe(false);
  });

  it("allows everything with an older API, which sends no list", () => {
    for (const permission of ["claims.view", "claims.file", "documents.upload", "claims.decide"] as const) expect(allows(older, permission)).toBe(true);
  });

  it("allows nothing to someone who is not signed in", () => {
    expect(allows({ kind: "signed-out" }, "claims.view")).toBe(false);
  });
});

describe("isOwnClaim", () => {
  it("is true only when the filer's id is the person's", () => {
    expect(isOwnClaim(handler, { filedById: 6 })).toBe(true);
    expect(isOwnClaim(handler, { filedById: 7 })).toBe(false);
    expect(isOwnClaim(handler, { filedById: null })).toBe(false);
    expect(isOwnClaim(handler, {})).toBe(false);
    expect(isOwnClaim(older, { filedById: 6 })).toBe(false);
    expect(isOwnClaim({ ...handler, personId: null }, { filedById: 6 })).toBe(false);
  });
});

describe("the role labels", () => {
  it("name each role", () => {
    expect(ROLE_LABELS).toEqual({ handler: "Claims handler", adjuster: "Adjuster", manager: "Claims manager", admin: "Organisation admin" });
  });
});
