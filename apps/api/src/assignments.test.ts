import { describe, expect, it, vi } from "vitest";
import { answerAssignment, answerOwnerList, answerTaking, readAssignment, readTakeBody } from "./assignments.js";
import type { Claim, ClaimStore, Owner } from "./claims.js";
import type { FindOrganisation, Membership } from "./organisations.js";

const PUDDLE = { id: 2, name: "Puddle Mutual" };

/** The made-up people of organisation 2, one of each role. */
const MEMBERS: Record<string, Membership> = {
  "riley@example.com": { ...PUDDLE, role: "manager", personId: 2 },
  "taylor@example.com": { ...PUDDLE, role: "handler", personId: 6 },
  "casey@example.com": { ...PUDDLE, role: "adjuster", personId: 7 },
  "drew@example.com": { ...PUDDLE, role: "admin", personId: 8 },
};

const find: FindOrganisation = async (email) => MEMBERS[email];

const OWNERS: Owner[] = [
  { id: 6, name: "Taylor Example", role: "handler" },
  { id: 7, name: "Casey Example", role: "adjuster" },
];

const claimOf = (ownerId: number | null): Claim => ({
  id: 4,
  policyNumber: "RD-00000004",
  product: "pet",
  holderName: "Edda Thunderby",
  description: "The rabbit caught a cold",
  status: "open",
  amountCents: 12_345,
  reportedOn: "2026-07-12",
  channel: "web",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: null,
  filedById: null,
  owner: OWNERS.find((owner) => owner.id === ownerId)?.name ?? null,
  ownerId,
  assignedBy: ownerId === null ? null : "Riley Example",
  assignedOn: ownerId === null ? null : "2026-12-20",
  incidentOn: null,
  incidentPlace: null,
  cause: null,
  detailsVersion: 1,
  coverLimitCents: null,
  deductibleCents: null,
  assignBy: null,
  decideBy: null,
  stage: "filed",
  openBlockingConditions: 0,
});

/** A store whose change gives `changed`, and whose claim 4 of organisation 2 is `shown` when asked again. */
function storeOf({ changed, shown, owner }: { changed?: Claim; shown?: Claim; owner?: Owner } = {}) {
  const order: string[] = [];
  const noted =
    <T>(name: string, value: T) =>
    async () => {
      order.push(name);
      return value;
    };
  const store: ClaimStore = {
    list: vi.fn(noted("list", [])),
    find: vi.fn(noted("find", shown)),
    file: vi.fn(noted("file", undefined)),
    decide: vi.fn(noted("decide", undefined)),
    owners: vi.fn(noted("owners", OWNERS)),
    findOwner: vi.fn(noted("findOwner", owner)),
    take: vi.fn(noted("take", changed)),
    assign: vi.fn(noted("assign", changed)),
    editDetails: vi.fn(noted("editDetails", undefined)),
    moveStage: vi.fn(noted("moveStage", undefined)),
  };
  return { store, order };
}

const NOT_PERMITTED = { status: 403, body: { error: { code: "not_permitted", message: "Your role does not allow this." } } };

describe("readAssignment", () => {
  it("takes a new owner or nobody, with the owner that was seen", () => {
    expect(readAssignment({ ownerId: 7, currentOwnerId: 6 })).toEqual({ ok: true, assignment: { ownerId: 7, currentOwnerId: 6 } });
    expect(readAssignment({ ownerId: null, currentOwnerId: 6 })).toEqual({ ok: true, assignment: { ownerId: null, currentOwnerId: 6 } });
    expect(readAssignment({ ownerId: 6, currentOwnerId: null })).toEqual({ ok: true, assignment: { ownerId: 6, currentOwnerId: null } });
    expect(readAssignment({ ownerId: 2_147_483_647, currentOwnerId: null }).ok).toBe(true);
  });

  it.each([
    ["ownerId", { ownerId: "6", currentOwnerId: null }],
    ["ownerId", { ownerId: 1.5, currentOwnerId: null }],
    ["ownerId", { ownerId: 0, currentOwnerId: null }],
    ["ownerId", { ownerId: 2_147_483_648, currentOwnerId: null }],
    ["ownerId", { currentOwnerId: null }],
    ["currentOwnerId", { ownerId: 6 }],
    ["currentOwnerId", { ownerId: 6, currentOwnerId: 2_147_483_648 }],
    ["currentOwnerId", { ownerId: 6, currentOwnerId: "none" }],
  ])("refuses a wrong %s and names it", (field, body) => {
    expect(readAssignment(body)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field, message: "Reload the claim and try again." } } } });
  });

  it("refuses the owner the claim has already, naming the new owner", () => {
    for (const id of [6, null]) {
      expect(readAssignment({ ownerId: id, currentOwnerId: id })).toEqual({
        ok: false,
        answer: { status: 400, body: { error: { code: "bad_request", field: "ownerId", message: "This person already owns the claim." } } },
      });
    }
  });

  it.each([
    ["a field it does not know", { ownerId: 6, currentOwnerId: null, ownerEmail: "taylor@example.com" }],
    ["no body", undefined],
    ["a list", []],
  ])("refuses %s without naming an input", (_name, body) => {
    const read = readAssignment(body);
    expect(read).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request" } } } });
    if (!read.ok) expect(read.answer.body.error.field).toBeUndefined();
  });
});

describe("readTakeBody", () => {
  it("takes no body or an empty one, and nothing else", () => {
    expect(readTakeBody(undefined)).toEqual({ ok: true });
    expect(readTakeBody({})).toEqual({ ok: true });
    for (const body of [{ ownerId: 6 }, [], "made up"]) expect(readTakeBody(body)).toMatchObject({ ok: false, answer: { status: 400 } });
  });
});

describe("answerOwnerList", () => {
  it("gives a manager the people who may own claims, asked with those roles", async () => {
    const { store } = storeOf();
    expect(await answerOwnerList("riley@example.com", "2", { find, store })).toEqual({ status: 200, body: { data: OWNERS } });
    expect(store.owners).toHaveBeenCalledWith(2, ["handler", "adjuster"]);
  });

  it.each(["taylor@example.com", "casey@example.com", "drew@example.com"])("refuses %s, whose role cannot assign, and reads nothing", async (email) => {
    const { store } = storeOf();
    expect(await answerOwnerList(email, "2", { find, store })).toEqual(NOT_PERMITTED);
    expect(store.owners).not.toHaveBeenCalled();
  });

  it("answers 404 for another organisation", async () => {
    const { store } = storeOf();
    expect((await answerOwnerList("riley@example.com", "1", { find, store })).status).toBe(404);
    expect(store.owners).not.toHaveBeenCalled();
  });
});

describe("answerTaking", () => {
  it("makes the person the owner, asked with the roles that own claims", async () => {
    const { store } = storeOf({ changed: claimOf(6) });
    expect(await answerTaking("taylor@example.com", "2", "4", undefined, { find, store })).toEqual({ status: 200, body: claimOf(6) });
    expect(store.take).toHaveBeenCalledWith(2, 4, "taylor@example.com", ["handler", "adjuster"], { kind: "person", personId: 6 });
  });

  it.each(["riley@example.com", "drew@example.com"])("refuses %s, whose role cannot own claims, before the body, and changes nothing", async (email) => {
    const { store } = storeOf({ changed: claimOf(2) });
    for (const body of [{}, { made: "up" }]) expect(await answerTaking(email, "2", "4", body, { find, store })).toEqual(NOT_PERMITTED);
    expect(store.take).not.toHaveBeenCalled();
    expect(store.find).not.toHaveBeenCalled();
  });

  it("answers 400 for a body that is not empty, and changes nothing", async () => {
    const { store } = storeOf();
    expect((await answerTaking("taylor@example.com", "2", "4", { ownerId: 7 }, { find, store })).status).toBe(400);
    expect(store.take).not.toHaveBeenCalled();
  });

  it.each([
    ["the claim is not there", undefined, 404, "not_found"],
    ["someone owns the claim", claimOf(7), 409, "owner_changed"],
    ["the claim is still unassigned, so the person was removed", claimOf(null), 403, "no_organisation"],
  ])("tells, when nothing changed, that %s", async (_name, shown, status, code) => {
    const { store } = storeOf({ shown });
    expect(await answerTaking("taylor@example.com", "2", "4", {}, { find, store })).toMatchObject({ status, body: { error: { code } } });
  });

  it.each(["abc", "0", "2147483648"])("answers 404 for the claim id %s, and changes nothing", async (id) => {
    const { store } = storeOf();
    expect((await answerTaking("taylor@example.com", "2", id, {}, { find, store })).status).toBe(404);
    expect(store.take).not.toHaveBeenCalled();
  });
});

describe("answerAssignment", () => {
  it("gives the claim to the new owner, asked with the roles that own claims, before any lookup of owners", async () => {
    const { store, order } = storeOf({ changed: claimOf(7) });
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: 7, currentOwnerId: 6 }, { find, store })).toEqual({ status: 200, body: claimOf(7) });
    expect(store.assign).toHaveBeenCalledWith(2, 4, { ownerId: 7, currentOwnerId: 6 }, "riley@example.com", ["handler", "adjuster"], { kind: "person", personId: 2 });
    expect(order).toEqual(["assign"]);
  });

  it.each(["taylor@example.com", "casey@example.com", "drew@example.com"])("refuses %s, whose role cannot assign, before the body, and changes nothing", async (email) => {
    const { store } = storeOf({ changed: claimOf(7) });
    for (const body of [{ ownerId: 7, currentOwnerId: null }, { made: "up" }]) expect(await answerAssignment(email, "2", "4", body, { find, store })).toEqual(NOT_PERMITTED);
    expect(store.assign).not.toHaveBeenCalled();
    expect(store.find).not.toHaveBeenCalled();
  });

  it.each([
    ["a body with another field", { ownerId: 7, currentOwnerId: 6, note: "Made up" }, undefined],
    ["an owner that is not a whole number", { ownerId: "7", currentOwnerId: 6 }, "ownerId"],
    ["no current owner", { ownerId: 7 }, "currentOwnerId"],
    ["the same owner", { ownerId: 6, currentOwnerId: 6 }, "ownerId"],
    ["an owner beyond the range of ids", { ownerId: 2_147_483_648, currentOwnerId: 6 }, "ownerId"],
    ["a current owner beyond the range of ids", { ownerId: 7, currentOwnerId: 2_147_483_648 }, "currentOwnerId"],
  ])("answers 400 for %s, and changes nothing", async (_name, body, field) => {
    const { store } = storeOf();
    const answer = await answerAssignment("riley@example.com", "2", "4", body, { find, store });
    expect(answer).toMatchObject({ status: 400, body: { error: { code: "bad_request" } } });
    expect(answer.status === 400 && "error" in answer.body ? answer.body.error.field : "none").toBe(field);
    expect(store.assign).not.toHaveBeenCalled();
  });

  it("answers 404 when nothing changed and the claim is not there, without looking up the owner", async () => {
    const { store, order } = storeOf();
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: 7, currentOwnerId: 6 }, { find, store })).toMatchObject({ status: 404 });
    expect(order).toEqual(["assign", "find"]);
  });

  it("answers 409 when someone else changed the owner, without looking up the new owner", async () => {
    const { store, order } = storeOf({ shown: claimOf(null), owner: OWNERS[1] });
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: 7, currentOwnerId: 6 }, { find, store })).toMatchObject({
      status: 409,
      body: { error: { code: "owner_changed" } },
    });
    expect(store.findOwner).not.toHaveBeenCalled();
    expect(order).toEqual(["assign", "find"]);
  });

  it("answers 422 for a new owner who is not a person of the organisation who may own claims", async () => {
    const { store, order } = storeOf({ shown: claimOf(6) });
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: 8, currentOwnerId: 6 }, { find, store })).toEqual({
      status: 422,
      body: { error: { code: "unknown_owner", message: "Choose a claims handler or adjuster of your organisation.", field: "ownerId" } },
    });
    expect(store.findOwner).toHaveBeenCalledWith(2, 8, ["handler", "adjuster"]);
    expect(order).toEqual(["assign", "find", "findOwner"]);
  });

  it("answers 403 when an unassignment changed nothing on the owner that was expected, without looking up an owner", async () => {
    const { store } = storeOf({ shown: claimOf(6) });
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: null, currentOwnerId: 6 }, { find, store })).toMatchObject({
      status: 403,
      body: { error: { code: "no_organisation" } },
    });
    expect(store.findOwner).not.toHaveBeenCalled();
  });

  it("answers 403 when the claim and the new owner are as expected, so the person was removed", async () => {
    const { store } = storeOf({ shown: claimOf(6), owner: OWNERS[1] });
    expect(await answerAssignment("riley@example.com", "2", "4", { ownerId: 7, currentOwnerId: 6 }, { find, store })).toMatchObject({
      status: 403,
      body: { error: { code: "no_organisation" } },
    });
  });

  it("answers 404 for another organisation, and changes nothing", async () => {
    const { store } = storeOf({ changed: claimOf(7) });
    expect((await answerAssignment("riley@example.com", "1", "4", { ownerId: 7, currentOwnerId: 6 }, { find, store })).status).toBe(404);
    expect(store.assign).not.toHaveBeenCalled();
  });
});
