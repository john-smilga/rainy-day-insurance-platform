import { describe, expect, it, vi } from "vitest";
import { answerDetailsChange, readDetailsChange } from "./claim-details.js";
import type { Claim, ClaimStore } from "./claims.js";
import type { FindOrganisation, Membership } from "./organisations.js";

const TODAY = "2026-08-02";
const now = () => new Date(`${TODAY}T10:00:00Z`);
const UMBRELLA = { id: 1, name: "Umbrella & Sons" };

/** The made-up people of organisation 1. */
const MEMBERS: Record<string, Membership> = {
  "avery@example.com": { ...UMBRELLA, role: "handler", personId: 3 },
  "morgan@example.com": { ...UMBRELLA, role: "adjuster", personId: 4 },
  "jordan@example.com": { ...UMBRELLA, role: "manager", personId: 1 },
  "quinn@example.com": { ...UMBRELLA, role: "admin", personId: 5 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];

const CLAIM: Claim = {
  id: 4,
  policyNumber: "RD-00000004",
  product: "home",
  holderName: "Ada Rainwater",
  description: "Water came through the roof",
  status: "open",
  amountCents: 12_345,
  reportedOn: "2026-07-12",
  channel: "web",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: "Avery Example",
  filedById: 3,
  owner: null,
  ownerId: null,
  assignedBy: null,
  assignedOn: null,
  incidentOn: "2026-07-10",
  incidentPlace: "14 Puddle Lane, Drizzleton",
  cause: "storm",
  detailsVersion: 2,
  coverLimitCents: 25_000_000,
  deductibleCents: 100_000,
  assignBy: "2026-07-14",
  decideBy: "2026-08-02",
  stage: "filed",
  openBlockingConditions: 0,
};

/** A store whose edit gives `edited`, and whose claim 4 of organisation 1 is `shown` when asked again. */
function storeOf({ edited, shown }: { edited?: Claim; shown?: Claim | undefined } = {}) {
  const order: string[] = [];
  const noted =
    <T,>(name: string, value: T) =>
    async () => {
      order.push(name);
      return value;
    };
  const store: ClaimStore = {
    list: vi.fn(noted("list", [])),
    find: vi.fn(noted("find", shown)),
    file: vi.fn(noted("file", undefined)),
    decide: vi.fn(noted("decide", undefined)),
    owners: vi.fn(noted("owners", [])),
    findOwner: vi.fn(noted("findOwner", undefined)),
    take: vi.fn(noted("take", undefined)),
    assign: vi.fn(noted("assign", undefined)),
    editDetails: vi.fn(noted("editDetails", edited)),
    moveStage: vi.fn(noted("moveStage", undefined)),
  };
  return { store, order };
}

describe("readDetailsChange", () => {
  it("takes a version with the facts, trimmed", () => {
    expect(readDetailsChange({ detailsVersion: 2, incidentOn: "2026-07-01", incidentPlace: "  Rainport ferry terminal ", cause: "flood" }, TODAY)).toEqual({
      ok: true,
      request: { version: 2, change: { incidentOn: "2026-07-01", incidentPlace: "Rainport ferry terminal", cause: "flood" } },
    });
  });

  it.each([{ incidentOn: "2026-07-01" }, { incidentPlace: "At home" }, { cause: "water_leak" }])("takes one fact alone: %j", (fact) => {
    expect(readDetailsChange({ detailsVersion: 1, ...fact }, TODAY)).toEqual({ ok: true, request: { version: 1, change: fact } });
  });

  it("refuses a key it does not know, without naming an input", () => {
    for (const body of [{ detailsVersion: 1, cause: "flood", description: "Made up" }, { detailsVersion: 1, incident_on: "2026-07-01" }]) {
      const read = readDetailsChange(body, TODAY);
      expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request" } } } });
      if (!read.ok) expect(read.answer.body.error.field).toBeUndefined();
    }
  });

  it("refuses a body without a fact, without naming an input", () => {
    const read = readDetailsChange({ detailsVersion: 1 }, TODAY);
    expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request" } } } });
    if (!read.ok) expect(read.answer.body.error.field).toBeUndefined();
  });

  it.each(["incidentOn", "incidentPlace", "cause"])("refuses null for %s: a recorded fact is corrected, never erased", (field) => {
    expect(readDetailsChange({ detailsVersion: 1, [field]: null }, TODAY)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field } } } });
  });

  it.each([undefined, 0, 1.5, -1, "2", 2_147_483_648])("refuses the version %j, naming it", (detailsVersion) => {
    expect(readDetailsChange({ detailsVersion, cause: "flood" }, TODAY)).toMatchObject({
      ok: false,
      answer: { status: 400, body: { error: { field: "detailsVersion", message: "Reload the claim and try again." } } },
    });
  });

  it("refuses a day after today, and takes today", () => {
    expect(readDetailsChange({ detailsVersion: 1, incidentOn: "2026-08-03" }, TODAY)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field: "incidentOn" } } } });
    expect(readDetailsChange({ detailsVersion: 1, incidentOn: TODAY }, TODAY).ok).toBe(true);
  });

  it.each([
    [{ incidentOn: "1999-12-31" }, "incidentOn"],
    [{ incidentPlace: "  " }, "incidentPlace"],
    [{ incidentPlace: "x".repeat(201) }, "incidentPlace"],
    [{ cause: "hail" }, "cause"],
  ])("refuses %j, naming it", (fact, field) => {
    expect(readDetailsChange({ detailsVersion: 1, ...fact }, TODAY)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { field } } } });
  });

  it("refuses what is not an object", () => {
    for (const body of [undefined, null, "made up", [], 7]) expect(readDetailsChange(body, TODAY).ok).toBe(false);
  });
});

describe("answerDetailsChange", () => {
  const body = { detailsVersion: 2, cause: "flood" };
  const AVERY = { kind: "person", personId: 3 } as const;

  it("changes the facts, with the organisation, the claim, the version, the change, the roles that may edit and the person", async () => {
    const edited = { ...CLAIM, cause: "flood", detailsVersion: 3 };
    const { store } = storeOf({ edited });
    expect(await answerDetailsChange("avery@example.com", "1", "4", body, { find, store }, now)).toEqual({ status: 200, body: edited });
    expect(store.editDetails).toHaveBeenCalledWith(1, 4, { cause: "flood" }, 2, "avery@example.com", ["handler", "adjuster", "manager"], AVERY);
    expect(store.find).not.toHaveBeenCalled();
  });

  it("answers 404 for another organisation, 403 to an admin, 404 for an id that is not one and 400 for a wrong body, all before the store", async () => {
    const { store, order } = storeOf();
    expect(await answerDetailsChange("avery@example.com", "2", "4", body, { find, store }, now)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(await answerDetailsChange("quinn@example.com", "1", "4", body, { find, store }, now)).toMatchObject({ status: 403, body: { error: { code: "not_permitted" } } });
    expect(await answerDetailsChange("nobody@example.com", "1", "4", body, { find, store }, now)).toMatchObject({ status: 403, body: { error: { code: "no_organisation" } } });
    expect(await answerDetailsChange("avery@example.com", "1", "abc", body, { find, store }, now)).toMatchObject({ status: 404 });
    expect(await answerDetailsChange("avery@example.com", "1", "4", { cause: "flood" }, { find, store }, now)).toMatchObject({ status: 400 });
    expect(order).toEqual([]);
  });

  it("answers 404 when nothing changed and the claim is not there", async () => {
    const { store, order } = storeOf();
    expect(await answerDetailsChange("avery@example.com", "1", "4", body, { find, store }, now)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(order).toEqual(["editDetails", "find"]);
  });

  it("answers 409 already_decided for a decided claim, before a stale version", async () => {
    const { store } = storeOf({ shown: { ...CLAIM, status: "approved", detailsVersion: 5 } });
    expect(await answerDetailsChange("avery@example.com", "1", "4", body, { find, store }, now)).toEqual({
      status: 409,
      body: { error: { code: "already_decided", message: "Someone already decided this claim." } },
    });
  });

  it("answers 409 details_changed for another version, before a day after the report day", async () => {
    const { store } = storeOf({ shown: { ...CLAIM, detailsVersion: 3 } });
    expect(await answerDetailsChange("avery@example.com", "1", "4", { detailsVersion: 2, incidentOn: "2026-07-20" }, { find, store }, now)).toEqual({
      status: 409,
      body: { error: { code: "details_changed", message: "Someone changed the details of this claim first. Reload it to see them." } },
    });
  });

  it("answers 400 for a day after the report day, naming that day", async () => {
    const { store } = storeOf({ shown: CLAIM });
    expect(await answerDetailsChange("avery@example.com", "1", "4", { detailsVersion: 2, incidentOn: "2026-07-20" }, { find, store }, now)).toEqual({
      status: 400,
      body: { error: { code: "bad_request", field: "incidentOn", message: "Enter a day on or before the day the claim was reported, 2026-07-12." } },
    });
  });

  it("answers 200 with the claim as it is when every value sent is the one stored, and writes nothing more", async () => {
    const { store, order } = storeOf({ shown: CLAIM });
    const same = { detailsVersion: 2, cause: "storm", incidentPlace: " 14 Puddle Lane, Drizzleton " };
    expect(await answerDetailsChange("avery@example.com", "1", "4", same, { find, store }, now)).toEqual({ status: 200, body: CLAIM });
    expect(order).toEqual(["editDetails", "find"]);
  });

  it("never answers the claim to a person removed a moment ago, nor to one whose role lost the permission", async () => {
    const same = { detailsVersion: 2, cause: "storm" };
    for (const [later, code] of [
      [undefined, "no_organisation"],
      [{ ...UMBRELLA, role: "admin", personId: 3 }, "not_permitted"],
    ] as const) {
      let asked = 0;
      const changing: FindOrganisation = async () => {
        asked += 1;
        return asked === 1 ? MEMBERS["avery@example.com"] : later;
      };
      const { store } = storeOf({ shown: CLAIM });
      expect(await answerDetailsChange("avery@example.com", "1", "4", same, { find: changing, store }, now)).toMatchObject({ status: 403, body: { error: { code } } });
      expect(asked).toBe(2);
    }
  });

  it("answers 403 no_organisation when a real change was refused for the person alone", async () => {
    const { store } = storeOf({ shown: CLAIM });
    expect(await answerDetailsChange("avery@example.com", "1", "4", body, { find, store }, now)).toMatchObject({ status: 403, body: { error: { code: "no_organisation" } } });
  });
});
