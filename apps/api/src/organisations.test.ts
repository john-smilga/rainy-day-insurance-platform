import { describe, expect, it, vi } from "vitest";
import { answerOrganisationOverview, createOrganisationLookup, type FindOrganisation, readId } from "./organisations.js";

const PUDDLE = { id: 2, name: "Puddle Mutual" };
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

describe("answerOrganisationOverview", () => {
  const find: FindOrganisation = async (email) => (email === "riley@example.com" ? PUDDLE : undefined);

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
