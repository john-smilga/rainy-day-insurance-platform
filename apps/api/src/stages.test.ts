import { describe, expect, it, vi } from "vitest";
import type { Claim, ClaimStore } from "./claims.js";
import type { FindOrganisation, Membership } from "./organisations.js";
import { can, ROLES } from "./roles.js";
import { answerStageMove, moveFor, readStageMove, STAGE_LABELS, STAGE_MOVES, STAGES } from "./stages.js";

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
  detailsVersion: 1,
  coverLimitCents: 25_000_000,
  deductibleCents: 100_000,
  assignBy: "2026-07-14",
  decideBy: "2026-08-02",
  stage: "filed",
  openBlockingConditions: 0,
};

const DECIDED: Claim = { ...CLAIM, status: "rejected", decidedOn: "2026-07-20", decidedBy: "Morgan Example", stage: "decided" };

/** A store whose move gives `moved`, and whose claim 4 of organisation 1 is `shown` when asked again. */
function storeOf({ moved, shown }: { moved?: Claim; shown?: Claim | undefined } = {}) {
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
    editDetails: vi.fn(noted("editDetails", undefined)),
    moveStage: vi.fn(noted("moveStage", moved)),
  };
  return { store, order };
}

const error = (status: number, code: string) => ({ status, body: { error: expect.objectContaining({ code }) } });

describe("the stages and their moves", () => {
  it("are these six, with their words", () => {
    expect(STAGES).toEqual(["filed", "gathering_evidence", "in_review", "decided", "paying", "closed"]);
    expect(STAGES.map((stage) => STAGE_LABELS[stage])).toEqual(["Filed", "Gathering evidence", "In review", "Decided", "Paying", "Closed"]);
  });

  it("are exactly these moves, each with the status and the permission it needs", () => {
    expect(STAGE_MOVES).toEqual([
      { from: "filed", to: "gathering_evidence", status: null, permission: "claims.stage" },
      { from: "filed", to: "in_review", status: null, permission: "claims.stage" },
      { from: "gathering_evidence", to: "in_review", status: null, permission: "claims.stage" },
      { from: "in_review", to: "gathering_evidence", status: null, permission: "claims.stage" },
      { from: "decided", to: "paying", status: "approved", permission: "claims.close" },
      { from: "decided", to: "closed", status: "rejected", permission: "claims.close" },
      { from: "paying", to: "closed", status: null, permission: "claims.close" },
    ]);
  });

  it("never lets people move a claim to decided, or move a closed claim", () => {
    expect(STAGE_MOVES.filter((move) => move.to === "decided" || move.from === "closed")).toEqual([]);
    expect(moveFor("in_review", "decided")).toBeUndefined();
    expect(moveFor("closed", "paying")).toBeUndefined();
    expect(moveFor("filed", "in_review")).toMatchObject({ permission: "claims.stage" });
  });

  it("gives claims.stage to every role that has claims.close, so the route can ask for claims.stage first", () => {
    for (const role of ROLES) if (can(role, "claims.close")) expect(can(role, "claims.stage")).toBe(true);
  });
});

describe("readStageMove", () => {
  it("takes where to and the stage that was seen", () => {
    expect(readStageMove({ stage: "in_review", currentStage: "filed" })).toEqual({ ok: true, from: "filed", to: "in_review" });
  });

  it("refuses a key it does not know, without naming an input", () => {
    const read = readStageMove({ stage: "in_review", currentStage: "filed", note: "made up" });
    expect(read).toEqual({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", message: "The request is not valid." } } } });
  });

  it.each([
    ["stage", { currentStage: "filed" }],
    ["stage", { stage: "In review", currentStage: "filed" }],
    ["stage", { stage: null, currentStage: "filed" }],
    ["currentStage", { stage: "in_review" }],
    ["currentStage", { stage: "in_review", currentStage: "open" }],
  ])("refuses a missing or wrong %s and names it", (field, body) => {
    expect(readStageMove(body)).toMatchObject({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", field } } } });
  });

  it("refuses the same stage twice", () => {
    expect(readStageMove({ stage: "filed", currentStage: "filed" })).toEqual({
      ok: false,
      answer: { status: 400, body: { error: { code: "bad_request", field: "stage", message: "The claim is already at this stage." } } },
    });
  });

  it.each([undefined, null, [], "filed"])("refuses %j, which is not an object", (body) => {
    expect(readStageMove(body)).toMatchObject({ ok: false, answer: { status: 400 } });
  });
});

describe("answerStageMove", () => {
  const body = { stage: "gathering_evidence", currentStage: "filed" };

  it("moves the claim, with the organisation, the claim, the move, the roles of its permission and the person", async () => {
    const moved = { ...CLAIM, stage: "gathering_evidence" };
    const { store } = storeOf({ moved });
    expect(await answerStageMove("avery@example.com", "1", "4", body, { find, store })).toEqual({ status: 200, body: moved });
    expect(store.moveStage).toHaveBeenCalledWith(
      1,
      4,
      { from: "filed", to: "gathering_evidence", status: null, permission: "claims.stage" },
      "avery@example.com",
      ["handler", "adjuster", "manager"],
      { kind: "person", personId: 3 },
    );
    expect(store.find).not.toHaveBeenCalled();
  });

  it("gives a move after the decision its status, and only the manager's role", async () => {
    const { store } = storeOf({ moved: { ...DECIDED, stage: "closed" } });
    await answerStageMove("jordan@example.com", "1", "4", { stage: "closed", currentStage: "decided" }, { find, store });
    expect(store.moveStage).toHaveBeenCalledWith(1, 4, { from: "decided", to: "closed", status: "rejected", permission: "claims.close" }, "jordan@example.com", ["manager"], {
      kind: "person",
      personId: 1,
    });
  });

  it.each([
    ["another organisation", "avery@example.com", "2", "4", body, 404, "not_found"],
    ["an admin", "quinn@example.com", "1", "4", body, 403, "not_permitted"],
    ["an id that is not one", "avery@example.com", "1", "4x", body, 404, "not_found"],
    ["a wrong body", "avery@example.com", "1", "4", { stage: "done", currentStage: "filed" }, 400, "bad_request"],
    ["a pair that is not a move", "avery@example.com", "1", "4", { stage: "decided", currentStage: "in_review" }, 422, "stage_not_allowed"],
    ["a move back to filed", "avery@example.com", "1", "4", { stage: "filed", currentStage: "in_review" }, 422, "stage_not_allowed"],
    ["a handler after the decision", "avery@example.com", "1", "4", { stage: "closed", currentStage: "decided" }, 403, "not_permitted"],
    ["an adjuster after the decision", "morgan@example.com", "1", "4", { stage: "paying", currentStage: "decided" }, 403, "not_permitted"],
  ])("answers %s before the store", async (_name, email, organisationId, claimId, sent, status, code) => {
    const { store } = storeOf();
    expect(await answerStageMove(email, organisationId, claimId, sent, { find, store })).toMatchObject(error(status, code));
    expect(store.moveStage).not.toHaveBeenCalled();
    expect(store.find).not.toHaveBeenCalled();
  });

  it("answers 404 when nothing changed and the claim is not there", async () => {
    const { store, order } = storeOf({ shown: undefined });
    expect(await answerStageMove("avery@example.com", "1", "4", body, { find, store })).toMatchObject(error(404, "not_found"));
    expect(order).toEqual(["moveStage", "find"]);
  });

  it("answers 409 stage_changed when the claim is at another stage, before a status that does not fit", async () => {
    const { store } = storeOf({ shown: { ...DECIDED, stage: "closed" } });
    expect(await answerStageMove("jordan@example.com", "1", "4", { stage: "paying", currentStage: "decided" }, { find, store })).toMatchObject(error(409, "stage_changed"));
  });

  it("answers 422 stage_not_allowed when the status does not fit the move, as paying for a rejected claim", async () => {
    const { store } = storeOf({ shown: DECIDED });
    expect(await answerStageMove("jordan@example.com", "1", "4", { stage: "paying", currentStage: "decided" }, { find, store })).toMatchObject(error(422, "stage_not_allowed"));
  });

  it("never answers the claim to a person removed a moment ago, nor to one whose role lost the permission", async () => {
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
      const answer = await answerStageMove("avery@example.com", "1", "4", body, { find: changing, store });
      expect(answer).toMatchObject(error(403, code));
      expect(JSON.stringify(answer)).not.toContain("Ada Rainwater");
      expect(asked).toBe(2);
    }
  });

  it("answers 409 stage_changed when the person may still move it and the claim is as seen, as after a move away and back", async () => {
    const { store } = storeOf({ shown: CLAIM });
    expect(await answerStageMove("avery@example.com", "1", "4", body, { find, store })).toMatchObject(error(409, "stage_changed"));
  });
});
