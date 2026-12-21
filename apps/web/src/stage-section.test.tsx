import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Claim } from "./claims";
import { RELOADING_CLAIM } from "./owner-section";
import { StageArea, type StageAreaProps } from "./stage-section";
import { movesFor, STAGE_CHANGED, STAGES_NOT_AVAILABLE, STAGE_UNCONFIRMED } from "./stages";

const claimOf = (fields: Partial<Claim> = {}): Claim => ({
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
  ...fields,
});

const HANDLER = (permission: string) => permission === "claims.stage";
const MANAGER = () => true;

const draw = (props: Partial<StageAreaProps> & { claim: Claim }, allows: (permission: "claims.stage" | "claims.close") => boolean = HANDLER) =>
  renderToStaticMarkup(
    <StageArea moves={movesFor(props.claim, allows)} sending={undefined} busy={false} result={undefined} onMove={() => undefined} {...props} />,
  );

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1]?.replace(/<[^>]*>/g, ""));

describe("the stage section", () => {
  it("draws nothing for a claim of an older API without a stage", () => {
    const { stage: _stage, ...older } = claimOf();
    expect(draw({ claim: older }, MANAGER)).toBe("");
  });

  it("shows the stage as a badge with a button for each move the person may make", () => {
    const html = draw({ claim: claimOf() });
    expect(html).toContain(">Stage<");
    expect(html).toContain(">Filed<");
    expect(buttons(html)).toEqual(["Move to Gathering evidence", "Move to In review"]);
  });

  it("offers a manager the moves after the decision, and a handler none", () => {
    const approved = claimOf({ status: "approved", stage: "decided" });
    expect(buttons(draw({ claim: approved }, MANAGER))).toEqual(["Move to Paying"]);
    expect(buttons(draw({ claim: claimOf({ status: "rejected", stage: "decided" }) }, MANAGER))).toEqual(["Move to Closed"]);
    expect(draw({ claim: approved })).toBe("");
  });

  it("draws nothing without a move and without a message, as for a closed claim or an admin", () => {
    expect(draw({ claim: claimOf({ status: "approved", stage: "closed" }) }, MANAGER)).toBe("");
    expect(draw({ claim: claimOf() }, () => false)).toBe("");
  });

  it("says Moving… on the move on its way, and turns every button off while anything on the page is busy", () => {
    const html = draw({ claim: claimOf(), sending: "in_review", busy: true });
    expect(buttons(html)).toEqual(["Move to Gathering evidence", "Moving…"]);
    expect(html.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
    expect(draw({ claim: claimOf() })).not.toMatch(/<button[^>]* disabled=""/);
  });

  it("says the claim is loading after someone moved it first, then that someone came first once a fresh claim arrived", () => {
    const changed = { kind: "stage-changed" } as const;
    const waiting = draw({ claim: claimOf(), busy: true, reloading: "after-conflict", result: changed });
    expect(waiting).toContain(RELOADING_CLAIM);
    expect(waiting).not.toContain(STAGE_CHANGED);
    const arrived = draw({ claim: claimOf({ stage: "in_review" }), result: changed });
    expect(arrived).toContain(STAGE_CHANGED);
    expect(arrived).not.toContain(RELOADING_CLAIM);
  });

  it("removes the buttons once moves turned out not to be available or the session ended, and says so", () => {
    const missing = draw({ claim: claimOf(), result: { kind: "not-available" } });
    expect(missing).toContain(STAGES_NOT_AVAILABLE);
    expect(buttons(missing)).toEqual([]);
    expect(buttons(draw({ claim: claimOf(), result: { kind: "signed-out" } }))).toEqual([]);
  });

  it("keeps the buttons after a refusal or an answer that never came, with its message", () => {
    const refused = draw({ claim: claimOf(), result: { kind: "refused", message: "This claim cannot move to that stage." } });
    expect(refused).toContain("This claim cannot move to that stage.");
    expect(buttons(refused)).toHaveLength(2);
    expect(draw({ claim: claimOf(), result: { kind: "unconfirmed" } })).toContain(STAGE_UNCONFIRMED);
  });
});
