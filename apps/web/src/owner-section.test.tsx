import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Claim, Outcome } from "./claims";
import { draftAfterOwners, LOADING_CLAIM, reloadingMessage, ownerLabel, settleAnswer, followDraft, RELOADING_CLAIM, OWNERS_FAILED, OwnerArea, type OwnerAreaProps, type OwnerDraft, ownerFromOption, ownerMessage, ownerResultAfterLoad, optionValue, sectionsReloading } from "./owner-section";
import { type Owner, OWNER_CHANGED, type OwnerResult, OWNER_UNCONFIRMED, OWNERS_NOT_AVAILABLE } from "./owners";

const OWNERS: Owner[] = [
  { id: 3, name: "Avery Made-up", role: "handler" },
  { id: 4, name: "Morgan Made-up", role: "adjuster" },
];

const claimOf = (ownerId: number | null): Claim => ({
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
  owner: OWNERS.find((owner) => owner.id === ownerId)?.name ?? null,
  ownerId,
  assignedBy: null,
  assignedOn: null,
});

const loaded: Outcome<Owner[]> = { kind: "loaded", value: OWNERS };

const draw = (props: Partial<OwnerAreaProps> & { claim: Claim }) => {
  const ownerId = props.claim.ownerId ?? null;
  return renderToStaticMarkup(
    <OwnerArea
      canOwn={false}
      canAssign={false}
      owners={undefined}
      draft={{ seenOwnerId: ownerId, chosen: ownerId }}
      sending={false}
      busy={false}
      result={undefined}
      onTake={() => undefined}
      onChoose={() => undefined}
      onSave={() => undefined}
      {...props}
    />,
  );
};

describe("the owner section", () => {
  it("offers to take a claim only to a role that owns claims, and only while nobody owns it", () => {
    expect(draw({ claim: claimOf(null), canOwn: true })).toContain("Take this claim");
    expect(draw({ claim: claimOf(4), canOwn: true })).toBe("");
    expect(draw({ claim: claimOf(null), canOwn: false })).toBe("");
  });

  it("offers a manager the possible owners and unassigned, with the current owner chosen", () => {
    const html = draw({ claim: claimOf(3), canAssign: true, owners: loaded });
    for (const text of ["Avery Made-up", "Morgan Made-up", ">Unassigned<", "Save owner"]) expect(html).toContain(text);
    expect(html).toMatch(/<option value="3" selected="">Avery Made-up/);
    expect(html).not.toContain("Take this claim");
    // Nothing to save while the choice is the owner already.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Save owner/);
  });

  it("keeps the current owner as a choice when they are not in the list", () => {
    const html = draw({ claim: { ...claimOf(null), owner: "Former Made-up", ownerId: 9 }, canAssign: true, owners: loaded });
    expect(html).toMatch(/<option value="9" selected="">Former Made-up/);
  });

  it("says when the list of owners cannot be loaded, and shows no select", () => {
    const html = draw({ claim: claimOf(3), canAssign: true, owners: { kind: "failed" } });
    expect(html).toContain(OWNERS_FAILED);
    expect(html).not.toContain("<select");
  });

  it("shows nothing to an admin, and nothing for a claim of an older API without owners", () => {
    expect(draw({ claim: claimOf(null) })).toBe("");
    const { ownerId: _id, owner: _owner, ...older } = claimOf(null);
    expect(draw({ claim: older, canOwn: true, canAssign: true, owners: loaded })).toBe("");
  });

  it("says someone changed the owner first", () => {
    expect(draw({ claim: claimOf(4), canAssign: true, owners: loaded, result: { kind: "owner-changed" } })).toContain(OWNER_CHANGED);
  });

  it("disables both actions while any change of the claim is on its way", () => {
    expect(draw({ claim: claimOf(null), canOwn: true, busy: true })).toMatch(/<button[^>]*disabled=""[^>]*>.*Take this claim/);
    const html = draw({ claim: claimOf(3), canAssign: true, owners: loaded, busy: true, draft: { seenOwnerId: 3, chosen: 4 } });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Save owner/);
    expect(draw({ claim: claimOf(3), canAssign: true, owners: loaded, draft: { seenOwnerId: 3, chosen: 4 } })).not.toMatch(/<button[^>]*disabled=""/);
  });

  it("hides the actions once owners turned out not to be available or the session ended", () => {
    const html = draw({ claim: claimOf(null), canOwn: true, result: { kind: "not-available" } });
    expect([html.includes(OWNERS_NOT_AVAILABLE), html.includes("Take this claim")]).toEqual([true, false]);
  });

  it("names what came of a change", () => {
    expect(ownerMessage({ kind: "unconfirmed" })).toBe(OWNER_UNCONFIRMED);
    expect(ownerMessage({ kind: "refused", message: "Made-up message." })).toBe("Made-up message.");
    expect(ownerMessage({ kind: "assigned", claim: claimOf(3) })).toBeUndefined();
  });
});

describe("a manager's draft of the owner", () => {
  it("is reset to the new owner when a reload shows another, so the earlier choice is never sent", () => {
    // The claim shows Avery; the manager chooses unassigned.
    let draft: OwnerDraft = followDraft({ seenOwnerId: 3, chosen: 3 }, 3);
    draft = { ...draft, chosen: null };
    expect(followDraft(draft, 3)).toBe(draft);
    // A reload shows Morgan: the draft starts again from Morgan.
    draft = followDraft(draft, 4);
    expect(draft).toEqual({ seenOwnerId: 4, chosen: 4 });
    // Only a choice made after the reset is sent, with Morgan as the owner seen.
    draft = { ...draft, chosen: ownerFromOption("") };
    expect(draft).toEqual({ seenOwnerId: 4, chosen: null });
  });

  it("turns owners into values of the select and back", () => {
    expect([optionValue(null), optionValue(4)]).toEqual(["", "4"]);
    expect([ownerFromOption(""), ownerFromOption("4"), ownerFromOption("made-up")]).toEqual([null, 4, null]);
  });
});

describe("after the chosen person turned out unable to own claims", () => {
  it("names what happened", () => {
    expect(ownerMessage({ kind: "unknown-owner", message: "Made-up message." })).toBe("Made-up message.");
  });

  it("goes back to the seen owner when the list loaded again no longer has the chosen person", () => {
    const draft: OwnerDraft = { seenOwnerId: 3, chosen: 4 };
    expect(draftAfterOwners(draft, OWNERS.slice(0, 1))).toEqual({ seenOwnerId: 3, chosen: 3 });
    expect(draftAfterOwners(draft, OWNERS)).toBe(draft);
  });

  it("keeps unassigned and the seen owner, which may not be in the list", () => {
    const unassigned: OwnerDraft = { seenOwnerId: 3, chosen: null };
    const seen: OwnerDraft = { seenOwnerId: 9, chosen: 9 };
    expect([draftAfterOwners(unassigned, []), draftAfterOwners(seen, OWNERS)]).toEqual([unassigned, seen]);
  });
});

describe("the wait for the claim after someone changed the owner first", () => {
  it("lasts until a claim that started loading after the answer is shown", () => {
    expect(sectionsReloading(undefined, 0)).toBe(false);
    expect([sectionsReloading(5, 3), sectionsReloading(5, 5), sectionsReloading(5, 6)]).toEqual([true, true, false]);
  });

  it("says someone came first only once the claim as it is now arrived", () => {
    const changed: OwnerResult = { kind: "owner-changed" };
    expect(draw({ claim: claimOf(4), canAssign: true, owners: loaded, busy: true, reloading: "after-conflict", result: changed })).not.toContain(OWNER_CHANGED);
    expect(draw({ claim: claimOf(4), canAssign: true, owners: loaded, result: changed })).toContain(OWNER_CHANGED);
  });

  it("is said in the section", () => {
    expect(draw({ claim: claimOf(4), canAssign: true, owners: loaded, busy: true, reloading: "after-conflict", result: { kind: "owner-changed" } })).toContain(RELOADING_CLAIM);
    expect(draw({ claim: claimOf(4), canAssign: true, owners: loaded })).not.toContain(RELOADING_CLAIM);
  });

  it("says only that the claim is loading when the reload follows a change that went through", () => {
    const html = draw({ claim: claimOf(4), canAssign: true, owners: loaded, busy: true, reloading: "after-change", result: undefined });
    expect([html.includes(LOADING_CLAIM), html.includes(RELOADING_CLAIM), html.includes("first")]).toEqual([true, false, false]);
    expect([reloadingMessage("after-change"), reloadingMessage("after-conflict")]).toEqual([LOADING_CLAIM, RELOADING_CLAIM]);
  });
});

describe("two possible owners of the same name", () => {
  const twins: Owner[] = [...OWNERS, { id: 5, name: "Avery Made-up", role: "adjuster" }];

  it("are told apart by role and id, and a unique name stays as it is", () => {
    expect(twins.map((owner) => ownerLabel(owner, twins))).toEqual(["Avery Made-up (handler, #3)", "Morgan Made-up", "Avery Made-up (adjuster, #5)"]);
    expect(ownerLabel({ id: 9, name: "Avery Made-up", role: "" }, twins)).toBe("Avery Made-up (#9)");
  });

  it("show so in the select", () => {
    const html = draw({ claim: claimOf(null), canAssign: true, owners: { kind: "loaded", value: twins } });
    for (const text of ["Avery Made-up (handler, #3)", "Avery Made-up (adjuster, #5)", ">Morgan Made-up<"]) expect(html).toContain(text);
    expect(html).not.toContain("@");
  });
});

describe("a section once its change was answered", () => {
  it("frees the page, or after a conflict holds every change from the answer and loads the claim again", () => {
    const calls: string[] = [];
    const handlers = { onBusy: (busy: boolean) => calls.push(`busy ${busy}`), onConflict: (at: number) => calls.push(`conflict ${at}`), onReload: () => calls.push("reload") };
    settleAnswer(false, { at: 4, current: true }, handlers);
    settleAnswer(true, { at: 6, current: true }, handlers);
    expect(calls).toEqual(["busy false", "busy false", "conflict 6", "reload"]);
  });
});

describe("a result once the claim was loaded again", () => {
  it("clears a passing failure only for a load that started after the answer, and keeps that someone came first", () => {
    expect(ownerResultAfterLoad({ kind: "unconfirmed" }, 2, 3)).toEqual({ kind: "unconfirmed" });
    expect(ownerResultAfterLoad({ kind: "unconfirmed" }, 4, 3)).toBeUndefined();
    expect(ownerResultAfterLoad({ kind: "owner-changed" }, 4, 3)).toEqual({ kind: "owner-changed" });
  });
});
