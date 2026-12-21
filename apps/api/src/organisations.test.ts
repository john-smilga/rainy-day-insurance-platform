import { describe, expect, it, vi } from "vitest";
import { answerOrganisationOverview, checkOrganisation, createOrganisationLookup, type FindOrganisation, type Membership, readId } from "./organisations.js";
import { ROLES } from "./roles.js";

const PUDDLE = { id: 2, name: "Puddle Mutual", personId: 2, role: "manager" };
const overview = { companies: [{ name: "Puddle Mutual", policies: 3, claims: 1, claimedCents: 12_300 }], latestClaims: [] };

describe("createOrganisationLookup", () => {
  /** A table of people with one row, found by its email. */
  const table = () => {
    const values: unknown[] = [];
    const find = createOrganisationLookup(async (_sql, given) => {
      values.push(given?.[0]);
      return { rows: given?.[0] === "riley@example.com" ? [PUDDLE] : [] };
    });
    return { find, values };
  };

  it("finds the organisation of a person", async () => {
    expect(await table().find("riley@example.com")).toEqual(PUDDLE);
  });

  it("finds nothing for someone who is not in the table", async () => {
    expect(await table().find("nobody@example.com")).toBeUndefined();
  });

  it("asks with the email in lower case", async () => {
    const { find, values } = table();
    expect(await find("Riley@Example.COM")).toEqual(PUDDLE);
    expect(values).toEqual(["riley@example.com"]);
  });

  it("fails when the database does", async () => {
    const find = createOrganisationLookup(() => Promise.reject(new Error("made up")));
    await expect(find("riley@example.com")).rejects.toThrow("made up");
  });

  it("asks for the person's id and role with the organisation", async () => {
    const asked: string[] = [];
    await createOrganisationLookup(async (sql) => {
      asked.push(sql);
      return { rows: [] };
    })("riley@example.com");
    expect(asked[0]).toContain('people.id AS "personId"');
    expect(asked[0]).toContain("people.role");
  });

  it.each([
    ["a role this API does not know", { ...PUDDLE, role: "owner" }],
    ["no role", { id: 2, name: "Puddle Mutual", personId: 2 }],
    ["a person id of 0", { ...PUDDLE, personId: 0 }],
    ["a person id that is not whole", { ...PUDDLE, personId: 1.5 }],
    ["a person id as text", { ...PUDDLE, personId: "2" }],
  ])("finds nothing for a row with %s", async (_name, row) => {
    expect(await createOrganisationLookup(async () => ({ rows: [row] }))("riley@example.com")).toBeUndefined();
  });
});

describe("readId", () => {
  it.each([
    ["1", 1],
    ["2147483647", 2_147_483_647],
  ])("reads %s", (value, id) => {
    expect(readId(value)).toBe(id);
  });

  it.each(["0", "-1", "01", "1.5", "1e3", "abc", "", "2147483648", "99999999999", undefined, 2])("refuses %j", (value) => {
    expect(readId(value)).toBeUndefined();
  });
});

describe("checkOrganisation", () => {
  const as = (role: Membership["role"]): FindOrganisation => async () => ({ id: 2, name: "Puddle Mutual", role, personId: 6 });

  it("gives the organisation, role and person id when the role has the permission", async () => {
    expect(await checkOrganisation("taylor@example.com", "2", as("handler"), "claims.file")).toEqual({ ok: true, id: 2, role: "handler", personId: 6 });
  });

  it("answers 403 not_permitted when the role lacks the permission", async () => {
    expect(await checkOrganisation("drew@example.com", "2", as("admin"), "claims.decide")).toEqual({
      ok: false,
      answer: { status: 403, body: { error: { code: "not_permitted", message: "Your role does not allow this." } } },
    });
  });

  it("answers 404, never 403, for another organisation, whatever the role", async () => {
    for (const role of ROLES) {
      expect(await checkOrganisation("taylor@example.com", "1", as(role), "claims.decide")).toMatchObject({ ok: false, answer: { status: 404 } });
    }
  });

  it("answers 404 for an id that is not one, before any lookup", async () => {
    const lookup = vi.fn(as("handler"));
    expect(await checkOrganisation("taylor@example.com", "x", lookup, "claims.view")).toMatchObject({ ok: false, answer: { status: 404 } });
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("answerOrganisationOverview", () => {
  const find: FindOrganisation = async (email) => (email === "riley@example.com" ? { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 } : undefined);

  it.each(ROLES)("gives the overview to a %s", async (role) => {
    const load = vi.fn(async () => overview);
    const asRole: FindOrganisation = async () => ({ id: 2, name: "Puddle Mutual", role, personId: 2 });
    expect(await answerOrganisationOverview("riley@example.com", "2", asRole, load)).toEqual({ status: 200, body: overview });
  });

  it("gives the overview of the person's own organisation", async () => {
    const load = vi.fn(async () => overview);
    expect(await answerOrganisationOverview("riley@example.com", "2", find, load)).toEqual({ status: 200, body: overview });
    expect(load).toHaveBeenCalledWith(2);
  });

  it("answers 404 for another organisation, and loads nothing", async () => {
    const load = vi.fn(async () => overview);
    expect(await answerOrganisationOverview("riley@example.com", "1", find, load)).toEqual({ status: 404, body: { error: { code: "not_found", message: "Not found." } } });
    expect(load).not.toHaveBeenCalled();
  });

  it("answers 404 for an id that is not one, before asking the database", async () => {
    const lookup = vi.fn(find);
    expect((await answerOrganisationOverview("riley@example.com", "two", lookup, async () => overview)).status).toBe(404);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("answers 403 to someone without an organisation", async () => {
    expect(await answerOrganisationOverview("nobody@example.com", "2", find, async () => overview)).toEqual({ status: 403, body: { error: { code: "no_organisation", message: "Your account has no organisation." } } });
  });
});
