import { afterEach, describe, expect, it, vi } from "vitest";
import type { Claim } from "./claims";
import {
  moveStage,
  movesFor,
  STAGE_CHANGED,
  STAGE_MOVES,
  STAGE_UNCONFIRMED,
  stageColor,
  stageLabel,
  stageMessage,
  type StageResult,
  stageResultAfterLoad,
  STAGES,
  STAGES_NOT_AVAILABLE,
} from "./stages";

const CLAIM: Claim = {
  id: 7,
  policyNumber: "RD-00000007",
  product: "travel",
  holderName: "Iris Fogwell",
  description: "The ferry did not sail",
  status: "open",
  amountCents: 125_050,
  reportedOn: "2026-07-01",
  channel: "agent",
  decidedOn: null,
  stage: "filed",
};

const errorOf = (code: string, message: string) => ({ error: { code, message } });

describe("the words and colours of the stages", () => {
  it("words every stage, and one it does not know by its value with a capital", () => {
    expect(STAGES.map(stageLabel)).toEqual(["Filed", "Gathering evidence", "In review", "Decided", "Paying", "Closed"]);
    expect(stageLabel("on_hold")).toBe("On hold");
  });

  it("gives each stage its colour, and zinc to one it does not know", () => {
    expect(STAGES.map(stageColor)).toEqual(["amber", "orange", "sky", "indigo", "lime", "zinc"]);
    expect(stageColor("on_hold")).toBe("zinc");
  });
});

describe("the moves", () => {
  it("are the API's, in its order", () => {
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

  const handler = (permission: string) => permission === "claims.stage";
  const manager = () => true;
  const targets = (claim: Pick<Claim, "stage" | "status">, allows: (permission: "claims.stage" | "claims.close") => boolean) => movesFor(claim, allows).map((move) => move.to);

  it.each([
    ["filed", "open", ["gathering_evidence", "in_review"]],
    ["gathering_evidence", "open", ["in_review"]],
    ["in_review", "in review", ["gathering_evidence"]],
  ])("offers a handler the moves from %s before the decision", (stage, status, moves) => {
    expect(targets({ stage, status }, handler)).toEqual(moves);
  });

  it("offers a handler no move after the decision", () => {
    for (const stage of ["decided", "paying", "closed"]) for (const status of ["approved", "rejected"]) expect(targets({ stage, status }, handler)).toEqual([]);
  });

  it("offers a manager paying only for an approved claim, closed only for a rejected one, and nothing at closed", () => {
    expect(targets({ stage: "decided", status: "approved" }, manager)).toEqual(["paying"]);
    expect(targets({ stage: "decided", status: "rejected" }, manager)).toEqual(["closed"]);
    expect(targets({ stage: "paying", status: "approved" }, manager)).toEqual(["closed"]);
    expect(targets({ stage: "closed", status: "approved" }, manager)).toEqual([]);
  });

  it("offers nothing without a permission, for a claim without a stage, or at a stage it does not know", () => {
    expect(targets({ stage: "filed", status: "open" }, () => false)).toEqual([]);
    expect(targets({ status: "open" }, manager)).toEqual([]);
    expect(targets({ stage: "on_hold", status: "open" }, manager)).toEqual([]);
  });
});

describe("a move of the stage", () => {
  afterEach(() => vi.unstubAllGlobals());

  const answering = (response: Response | (() => Promise<Response>)) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => (typeof response === "function" ? response() : response));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("sends where to and the stage that was seen, and is confirmed by the claim at that stage", async () => {
    const moved = { ...CLAIM, stage: "gathering_evidence" };
    const fetch = answering(Response.json(moved));
    expect(await moveStage(2, 7, "gathering_evidence", "filed")).toEqual({ kind: "moved", claim: moved });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/stage");
    const init = fetch.mock.calls[0]?.[1];
    expect([init?.method, init?.body]).toEqual(["POST", JSON.stringify({ stage: "gathering_evidence", currentStage: "filed" })]);
  });

  it.each([
    ["another claim", { ...CLAIM, id: 8, stage: "gathering_evidence" }],
    ["another stage", { ...CLAIM, stage: "filed" }],
    ["no claim", { ok: true }],
  ])("is unconfirmed by a 200 with %s", async (_name, body) => {
    answering(Response.json(body));
    expect(await moveStage(2, 7, "gathering_evidence", "filed")).toEqual({ kind: "unconfirmed" });
  });

  it.each([
    [409, errorOf("stage_changed", "Made-up message."), { kind: "stage-changed" }],
    [422, errorOf("stage_not_allowed", "This claim cannot move to that stage."), { kind: "refused", message: "This claim cannot move to that stage." }],
    [400, errorOf("bad_request", "Made-up message."), { kind: "refused", message: "Made-up message." }],
    [403, errorOf("not_permitted", "Your role does not allow this."), { kind: "refused", message: "Your role does not allow this." }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [401, errorOf("not_signed_in", "Sign in first."), { kind: "signed-out" }],
    [500, errorOf("failed", "Something went wrong."), { kind: "unconfirmed" }],
  ])("reads an answer of %i", async (status, body, result) => {
    answering(Response.json(body, { status }));
    expect(await moveStage(2, 7, "in_review", "filed")).toEqual(result);
  });

  it("is unconfirmed when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await moveStage(2, 7, "in_review", "filed")).toEqual({ kind: "unconfirmed" });
  });
});

describe("what came of a move", () => {
  it("names each result", () => {
    expect(stageMessage(undefined)).toBeUndefined();
    expect(stageMessage({ kind: "moved", claim: CLAIM })).toBeUndefined();
    expect(stageMessage({ kind: "stage-changed" })).toBe(STAGE_CHANGED);
    expect(STAGE_CHANGED).toBe("Someone moved this claim first. It now shows the stage it is in.");
    expect(stageMessage({ kind: "refused", message: "Made-up message." })).toBe("Made-up message.");
    expect(stageMessage({ kind: "not-available" })).toBe(STAGES_NOT_AVAILABLE);
    expect(stageMessage({ kind: "signed-out" })).toBe("Sign in again to move the stage.");
    expect(stageMessage({ kind: "unconfirmed" })).toBe(STAGE_UNCONFIRMED);
  });

  it("clears a passing failure only for a load that started after the answer, and keeps that someone came first", () => {
    const failed: StageResult = { kind: "unconfirmed" };
    const first: StageResult = { kind: "stage-changed" };
    expect(stageResultAfterLoad(failed, 5, 4)).toBeUndefined();
    expect(stageResultAfterLoad(failed, 3, 4)).toBe(failed);
    expect(stageResultAfterLoad(first, 9, 4)).toBe(first);
    expect(stageResultAfterLoad(undefined, 9, 4)).toBeUndefined();
  });
});
