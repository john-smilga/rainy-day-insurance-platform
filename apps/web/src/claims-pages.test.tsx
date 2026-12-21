import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimKey, Navigation, OverviewArea } from "./App";
import {
  afterLoad,
  checkNote,
  noteErrorAfterEdit,
  createClaimLoads,
  ClaimSections,
  ClaimDetails,
  ClaimForm,
  ClaimListTools,
  ClaimTable,
  claimsGate,
  DECIDED_BEFORE_SIGN_IN,
  NOT_RECORDED,
  offersDecision,
  resultAfterLoad,
  sectionsKey,
  type ShownClaim,
  DecisionArea,
  decisionMessage,
  filingAccess,
  goToFiledClaim,
  CANNOT_FILE,
  HeldContent,
  holdThroughRecheck,
  NewClaim,
  OWN_CLAIM,
  readForm,
} from "./claims-pages";
import {
  ALREADY_DECIDED,
  type Claim,
  DECISION_UNCONFIRMED,
  type DecisionResult,
  DECISIONS_NOT_AVAILABLE,
  firstPage,
  type ListView,
  loadClaims,
  type Outcome,
  UNCONFIRMED_MESSAGE,
} from "./claims";
import { centsFromDollars } from "./money";
import { pageFor } from "./pages";
import { allows, isOwnClaim } from "./permissions";
import type { Session } from "./session";

const CLAIM: Claim = {
  id: 7,
  policyNumber: "RD-00000007",
  product: "travel",
  holderName: "Iris Fogwell",
  description: "The ferry did not sail",
  status: "approved",
  amountCents: 125_050,
  reportedOn: "2026-07-01",
  channel: "agent",
  decidedOn: "2026-07-09",
};

const PUDDLE = { id: 2, name: "Puddle Mutual" };

/** A person whose role decides, on a claim someone else filed. */
const DECIDER = { canDecide: true, ownClaim: false };

describe("the page picker", () => {
  it.each([
    ["/", { kind: "home" }],
    ["/made-up/page", { kind: "home" }],
    ["/sign-in", { kind: "sign-in" }],
    ["/claims", { kind: "claims" }],
    ["/claims/", { kind: "claims" }],
    ["/claims/new", { kind: "new-claim" }],
    ["/claims/7", { kind: "claim", id: 7 }],
    ["/claims/abc", { kind: "claim", id: undefined }],
    ["/claims/0", { kind: "claim", id: undefined }],
    ["/claims/2147483648", { kind: "claim", id: undefined }],
    ["/claims/7/more", { kind: "home" }],
  ])("picks the page of %s", (path, page) => {
    expect(pageFor(path)).toEqual(page);
  });
});

describe("the gate of the claim pages", () => {
  it.each([
    ["loading", { kind: "loading" }],
    [{ kind: "signed-out" }, { kind: "sign-in" }],
    [{ kind: "unavailable" }, { kind: "message", text: expect.stringMatching(/Signing in is not possible/) }],
    [{ kind: "signed-in", name: "Riley Example" }, { kind: "message", text: "Claims are not available yet." }],
    [{ kind: "signed-in", name: "Riley Example", organisation: null }, { kind: "message", text: expect.stringMatching(/no organisation/) }],
    [{ kind: "signed-in", name: "Riley Example", organisation: "unavailable" }, { kind: "message", text: expect.stringMatching(/cannot be loaded/) }],
    [{ kind: "signed-in", name: "Riley Example", organisation: PUDDLE }, { kind: "organisation", organisation: PUDDLE }],
  ] as [Session | "loading", unknown][])("for %j", (session, gate) => {
    expect(claimsGate(session)).toEqual(gate);
  });
});

describe("the sidebar", () => {
  const draw = (session: Session | "loading") => renderToStaticMarkup(<Navigation page={{ kind: "claims" }} session={session} />);

  it("links to the claims only for a person with an organisation", () => {
    expect(draw({ kind: "signed-in", name: "Riley Example", organisation: PUDDLE })).toContain('href="/claims"');
    for (const session of ["loading", { kind: "signed-out" }, { kind: "signed-in", name: "Riley Example" }, { kind: "signed-in", name: "Riley Example", organisation: null }] as const) {
      expect(draw(session)).not.toContain('href="/claims"');
    }
  });
});

describe("the claim list", () => {
  const draw = (nextCursor: string | null, more: "idle" | "loading" | "failed" = "idle") =>
    renderToStaticMarkup(<ClaimTable view={{ kind: "shown", claims: [CLAIM], nextCursor, more }} onLoadMore={() => undefined} />);

  it("shows each claim with a link to it, and its amount in dollars", () => {
    const html = draw(null);
    expect(html).toContain('href="/claims/7"');
    expect(html).toContain("The ferry did not sail");
    expect(html).toContain("$1,250.50");
  });

  it("offers more only while there is a next page, and not twice at once", () => {
    expect(draw("made-up-cursor")).toContain("Load more");
    expect(draw(null)).not.toContain("Load more");
    expect(draw("made-up-cursor", "loading")).toMatch(/<button[^>]*disabled[^>]*>.*Loading…/);
    expect(draw("made-up-cursor", "failed")).toContain("cannot be loaded right now");
  });

  it.each([
    [{ kind: "not-available" }, "Claims are not available yet."],
    [{ kind: "signed-out" }, 'href="/sign-in"'],
    [{ kind: "shown", claims: [], nextCursor: null, more: "idle" }, "There are no claims here."],
  ] as [ListView, string][])("says what stands in place of the claims (%j)", (view, text) => {
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} />)).toContain(text);
  });
});

describe("the form for a new claim", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };

  it("turns dollars into cents", () => {
    expect(readForm(form({ policyNumber: "RD-00000001", description: "Made up", amount: "1,250.5" }))).toEqual({
      ok: true,
      claim: { policyNumber: "RD-00000001", description: "Made up", amountCents: 125_050 },
    });
  });

  it("names a description that is too long instead of cutting it", () => {
    const long = "x".repeat(2_001);
    expect(readForm(form({ policyNumber: "RD-00000001", description: long, amount: "10" }))).toEqual({ ok: false, errors: { description: expect.stringContaining("2,001") } });
    expect(readForm(form({ policyNumber: "RD-00000001", description: "x".repeat(2_000), amount: "10" })).ok).toBe(true);
  });

  it.each(["", "abc", "1.234", "-5", "1e3"])("names the amount when it is %j", (amount) => {
    expect(readForm(form({ policyNumber: "RD-00000001", description: "Made up", amount }))).toEqual({ ok: false, errors: { amountCents: expect.any(String) } });
  });

  it("shows each error next to its input, and one about the whole form", () => {
    const html = renderToStaticMarkup(
      <ClaimForm sending={false} errors={{ policyNumber: "Made-up policy message.", form: "Made-up form message." }} onSubmit={() => undefined} />,
    );
    // The class names mention data-invalid too, so only the attribute itself counts.
    expect(html).toMatch(/<input[^>]*name="policyNumber"[^>]*data-invalid=""|<input[^>]*data-invalid=""[^>]*name="policyNumber"/);
    expect(html).toContain("Made-up policy message.");
    expect(html).toContain("Made-up form message.");
    expect(html).not.toMatch(/<textarea[^>]*data-invalid=""/);
  });

  it("offers no way out while a claim is on its way", () => {
    expect(renderToStaticMarkup(<ClaimForm sending errors={{}} onSubmit={() => undefined} />)).not.toContain("Cancel");
    expect(renderToStaticMarkup(<ClaimForm sending errors={{}} onSubmit={() => undefined} />)).toMatch(/<fieldset[^>]*disabled/);
    expect(renderToStaticMarkup(<ClaimForm sending={false} errors={{}} onSubmit={() => undefined} />)).not.toMatch(/<fieldset[^>]*disabled/);
    expect(renderToStaticMarkup(<ClaimForm sending={false} errors={{}} onSubmit={() => undefined} />)).toContain("Up to 2,000 characters.");
    expect(renderToStaticMarkup(<ClaimForm sending={false} errors={{}} onSubmit={() => undefined} />)).toContain("Cancel");
  });

  it("replaces the form with the filed claim, so going back never shows it", () => {
    const location = { replace: vi.fn() };
    goToFiledClaim(location, { id: 501 });
    expect(location.replace).toHaveBeenCalledWith("/claims/501");
  });

  it("cannot be sent twice while it waits", () => {
    expect(renderToStaticMarkup(<ClaimForm sending errors={{}} onSubmit={() => undefined} />)).toMatch(/<button[^>]*disabled[^>]*>.*Filing…/);
  });
});

describe("money", () => {
  it.each([
    ["80", 8_000],
    ["$80", 8_000],
    ["0.01", 1],
    ["12.3", 1_230],
    ["1,000,000", 100_000_000],
    ["1,250", 125_000],
    ["1,250.50", 125_050],
    ["1250.5", 125_050],
  ])("reads %j", (text, cents) => {
    expect(centsFromDollars(text)).toBe(cents);
  });

  it.each(["12,50", "1,2,3", ",5", "1,25", "1,2500", "1,250,", "1,,250", "12.", ".5", "1.234", "$", "1 250", "-5", "1e3", "1234567890"])(
    "refuses %j",
    (text) => {
      expect(centsFromDollars(text)).toBeUndefined();
    },
  );
});

describe("one claim", () => {
  it("shows its fields", () => {
    const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: CLAIM }} />);
    for (const text of ["RD-00000007", "Iris Fogwell", "The ferry did not sail", "approved", "$1,250.50", "agent", "2026-07-09"]) expect(html).toContain(text);
  });

  it.each([
    [{ kind: "not-found" }, "This claim was not found."],
    [{ kind: "not-available" }, "Claims are not available yet."],
    [{ kind: "failed" }, "cannot be loaded right now"],
    [{ kind: "signed-out" }, 'href="/sign-in"'],
  ] as const)("says what stands in its place (%j)", (outcome, text) => {
    expect(renderToStaticMarkup(<ClaimDetails outcome={outcome} />)).toContain(text);
  });
});

describe("a session check while a page is open", () => {
  const riley: Session = { kind: "signed-in", name: "Riley Example", email: "riley@example.com", organisation: PUDDLE };

  it("keeps the page, such as a half-filled form, while the session is asked again and after the same answer", () => {
    const held = holdThroughRecheck(undefined, riley);
    expect(held?.organisation).toEqual(PUDDLE);
    expect(holdThroughRecheck(held, "loading")).toBe(held);
    expect(holdThroughRecheck(held, riley)).toBe(held);
    expect(holdThroughRecheck(held, { ...riley })?.owner).toBe(held?.owner);
  });

  it("names each new confirmation of the same person, so the list loads its first page again, and only then", () => {
    const held = holdThroughRecheck(undefined, riley);
    const during = holdThroughRecheck(held, "loading");
    expect(during?.confirmedBy).toBe(riley);
    const again = { ...riley };
    const confirmed = holdThroughRecheck(during, again);
    expect(confirmed?.confirmedBy).toBe(again);
    expect(confirmed?.owner).toBe(held?.owner);
  });

  it.each([
    ["another person", { ...riley, email: "jordan@example.com", name: "Jordan Example" }],
    ["another organisation", { ...riley, organisation: { id: 1, name: "Umbrella & Sons" } }],
  ] as [string, Session][])("starts afresh for %s", (_name, session) => {
    const held = holdThroughRecheck(undefined, riley);
    const next = holdThroughRecheck(held, session);
    expect(next).toBeDefined();
    expect(next?.owner).not.toBe(held?.owner);
  });

  it.each([{ kind: "signed-out" }, { kind: "unavailable" }, { ...riley, organisation: null }] as Session[])("lets go for %j", (session) => {
    expect(holdThroughRecheck(holdThroughRecheck(undefined, riley), session)).toBeUndefined();
  });

  it("shows nothing held before the first answer", () => {
    expect(holdThroughRecheck(undefined, "loading")).toBeUndefined();
  });
});

describe("filing a claim that may not have been stored", () => {
  it("says to check the claims, with a link to them, and keeps the form", () => {
    const html = renderToStaticMarkup(<ClaimForm sending={false} errors={{}} unconfirmed onSubmit={() => undefined} />);
    expect(html).toContain(UNCONFIRMED_MESSAGE);
    expect(html).toContain('href="/claims"');
    expect(html).toContain('name="policyNumber"');
  });
});

describe("an API that names the organisation but has no claims yet", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers no filing on the list, and no form at /claims/new", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Cannot GET", { status: 404 })));
    const outcome = await loadClaims(PUDDLE.id, { limit: 1 }, new AbortController().signal);
    const tools = renderToStaticMarkup(<ClaimListTools status={undefined} view={firstPage(outcome)} canFile onStatus={() => undefined} />);
    expect(tools).not.toContain("File a claim");
    expect(filingAccess(outcome)).toEqual({ kind: "message", text: "Claims are not available yet." });
  });

  it("offers both once the list has answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], nextCursor: null })));
    const outcome = await loadClaims(PUDDLE.id, { limit: 1 }, new AbortController().signal);
    expect(renderToStaticMarkup(<ClaimListTools status={undefined} view={firstPage(outcome)} canFile onStatus={() => undefined} />)).toContain("File a claim");
    expect(filingAccess(outcome)).toEqual({ kind: "form" });
  });

  it("waits for the list before showing the form, and sends to the sign-in when the session ended", () => {
    expect(filingAccess("loading")).toEqual({ kind: "loading" });
    expect(filingAccess({ kind: "signed-out" })).toEqual({ kind: "sign-in" });
    expect(filingAccess({ kind: "failed" }).kind).toBe("message");
  });
});

describe("held content during a session check", () => {
  const draw = (pending: boolean) =>
    renderToStaticMarkup(
      <HeldContent pending={pending}>
        <input name="policyNumber" defaultValue="RD-00000001" />
      </HeldContent>,
    );

  it("stays in the page while the check runs, hidden and inert, with a note instead", () => {
    const html = draw(true);
    expect(html).toContain('name="policyNumber"');
    expect(html).toMatch(/<div hidden="" inert="">/);
    expect(html).toContain("Loading…");
  });

  it("shows again once the session confirmed the same person and organisation", () => {
    const html = draw(false);
    expect(html).not.toMatch(/hidden|inert/);
    expect(html).not.toContain("Loading…");
  });
});

describe("long descriptions", () => {
  const long = `The made-up storm ${"kept going ".repeat(60)}`;
  const longClaim = { ...CLAIM, description: long };

  it("stay in a bounded column of the claim list, with the full text on hover", () => {
    const html = renderToStaticMarkup(<ClaimTable view={{ kind: "shown", claims: [longClaim], nextCursor: null, more: "idle" }} onLoadMore={() => undefined} />);
    expect(html).toMatch(/class="line-clamp-2 max-w-xs[^"]*" title="The made-up storm/);
  });

  it("stay in a bounded column of the home page's latest claims", () => {
    const overview = {
      companies: [{ name: "Puddle Mutual", policies: 3, claims: 1, claimedCents: 100 }],
      latestClaims: [{ id: 7, policyNumber: "RD-00000007", company: "Puddle Mutual", description: long, status: "open", amountCents: 100, reportedOn: "2026-07-01" }],
    };
    const html = renderToStaticMarkup(<OverviewArea view={{ kind: "shown", overview, scope: "organisation" }} />);
    expect(html).toMatch(/class="line-clamp-2 max-w-xs[^"]*" title="The made-up storm/);
  });

  it("show in full on the detail page", () => {
    const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: longClaim }} />);
    expect(html).toContain(long.trim());
    expect(html).not.toContain("line-clamp");
  });

  it("wrap anywhere on the detail page, as does a long note, so a word without spaces stays inside the grid", () => {
    const word = "x".repeat(400);
    const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...longClaim, status: "approved", decidedBy: null, decisionNote: word } }} />);
    expect(html.match(/<span class="whitespace-pre-wrap wrap-anywhere">/g)).toHaveLength(2);
    expect(html).toContain(word);
  });
});

describe("the key of a latest claim", () => {
  const claim = { policyNumber: "RD-00000007", company: "Puddle Mutual", description: "Made up", status: "open", amountCents: 100, reportedOn: "2026-07-01" };

  it("is its id, and for an older API its policy and place, so two claims of one policy never share one", () => {
    expect(claimKey({ ...claim, id: 7 }, 0)).toBe("7");
    expect(claimKey(claim, 0)).not.toBe(claimKey(claim, 1));
  });
});

describe("the decision on a claim", () => {
  const OPEN: Claim = { ...CLAIM, status: "open", decidedOn: null, decidedBy: null, decisionNote: null };
  const area = (claim: Claim, result?: DecisionResult, sending?: "approve" | "reject") =>
    renderToStaticMarkup(<DecisionArea canDecide ownClaim={false} claim={claim} result={result} note="" sending={sending} error={undefined} onNote={() => undefined} onDecide={() => undefined} />);

  it("offers a note and both buttons only on an undecided claim", () => {
    for (const status of ["open", "in review"]) {
      const html = area({ ...OPEN, status });
      for (const text of ["Approve", "Reject", 'name="note"']) expect(html).toContain(text);
    }
    expect(area(CLAIM)).toBe("");
    expect(area({ ...OPEN, status: "rejected" })).toBe("");
  });

  it("cannot be sent twice while one is on its way", () => {
    const html = area(OPEN, undefined, "approve");
    expect(html).toContain("Approving…");
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
  });

  it("says someone else decided first, and shows it next to their decision once loaded again", () => {
    expect(area(OPEN, { kind: "already-decided" })).toContain(ALREADY_DECIDED);
    const reloaded = area({ ...CLAIM, decidedBy: "Jordan Made-up" }, { kind: "already-decided" });
    expect([reloaded.includes(ALREADY_DECIDED), reloaded.includes("Approve")]).toEqual([true, false]);
  });

  it("offers no buttons once someone else decided first, even before their decision has loaded", () => {
    expect(offersDecision(OPEN, { kind: "already-decided" }, DECIDER)).toBe(false);
    expect(offersDecision(OPEN, { kind: "unconfirmed" }, DECIDER)).toBe(true);
    expect(offersDecision(OPEN, undefined, DECIDER)).toBe(true);
    const html = area(OPEN, { kind: "already-decided" });
    expect([html.includes(ALREADY_DECIDED), html.includes("Approve")]).toEqual([true, false]);
  });

  it("drops an older failure once the claim shown is decided, and keeps the notice that someone came first", () => {
    const decided = { ...OPEN, status: "approved", decidedOn: "2026-08-02" };
    expect(area(OPEN, { kind: "unconfirmed" })).toContain(DECISION_UNCONFIRMED);
    expect(area(decided, { kind: "unconfirmed" })).toBe("");
    expect(area(decided, { kind: "refused", message: "Made-up message." })).toBe("");
    expect(area(decided, { kind: "already-decided" })).toContain(ALREADY_DECIDED);
  });

  it.each([
    ["the session ended", { kind: "signed-out" }],
    ["decisions were not available", { kind: "not-available" }],
    ["a decision was not confirmed", { kind: "unconfirmed" }],
    ["a decision was refused", { kind: "refused", message: "Made-up message." }],
  ] as [string, DecisionResult][])("brings the buttons back after %s once a fresh load shows the claim undecided, with the draft note", (_name, result) => {
    expect(offersDecision(OPEN, result, DECIDER)).toBe(result.kind === "unconfirmed" || result.kind === "refused");
    // Attempt at generation 1, then a load that started after it.
    const fresh = resultAfterLoad(result, { ...OPEN }, 1, 1);
    expect(fresh).toBeUndefined();
    const html = renderToStaticMarkup(
      <DecisionArea canDecide ownClaim={false} claim={OPEN} result={fresh} note="Made-up draft" sending={undefined} error={undefined} onNote={() => undefined} onDecide={() => undefined} />,
    );
    expect([html.includes("Approve"), html.includes("Made-up draft"), html.includes('role="alert"')]).toEqual([true, true, false]);
  });

  it("keeps the notice that someone came first once the fresh load shows their decision", () => {
    const decided = { ...OPEN, status: "approved" };
    expect(resultAfterLoad({ kind: "already-decided" }, decided, 2, 1)).toEqual({ kind: "already-decided" });
  });

  describe("a load and an uncertain decision attempt", () => {
    it("keeps the warning, and never brings back hidden buttons, for a load that started before the attempt", () => {
      const loads = createClaimLoads();
      const before = loads.begin();
      const attemptAt = loads.attempt();
      expect(before.isCurrent()).toBe(false);
      for (const result of [{ kind: "unconfirmed" }, { kind: "signed-out" }, { kind: "not-available" }] as DecisionResult[]) {
        expect(resultAfterLoad(result, OPEN, before.started, attemptAt)).toBe(result);
      }
      const html = area(OPEN, resultAfterLoad({ kind: "unconfirmed" }, OPEN, before.started, attemptAt));
      expect(html).toContain(DECISION_UNCONFIRMED);
      expect(area(OPEN, resultAfterLoad({ kind: "signed-out" }, OPEN, before.started, attemptAt))).not.toContain("Approve");
    });

    it("keeps the warning for a load that started while the request ran and arrives after the unconfirmed answer", () => {
      const loads = createClaimLoads();
      loads.attempt();
      const during = loads.begin();
      const answeredAt = loads.attempt();
      expect(during.isCurrent()).toBe(false);
      const kept = resultAfterLoad({ kind: "unconfirmed" }, OPEN, during.started, answeredAt);
      expect(kept).toEqual({ kind: "unconfirmed" });
      expect(area(OPEN, kept)).toContain(DECISION_UNCONFIRMED);
    });

    it("clears the warning only for a load that started after the answer came and shows the claim still undecided", () => {
      const loads = createClaimLoads();
      loads.attempt();
      const answeredAt = loads.attempt();
      const after = loads.begin();
      expect(after.isCurrent()).toBe(true);
      expect(resultAfterLoad({ kind: "unconfirmed" }, OPEN, after.started, answeredAt)).toBeUndefined();
    });
  });

  it("offers no form and no message on a claim of an older API, which has no decision fields", () => {
    const { decidedBy: _by, decisionNote: _note, ...older } = OPEN;
    expect(offersDecision(older, undefined, DECIDER)).toBe(false);
    expect(area(older)).toBe("");
    expect(offersDecision({ ...OPEN, decidedBy: null }, undefined, DECIDER)).toBe(true);
  });

  it("still says calmly that decisions are not available after a rollback to an older API once the page was loaded", () => {
    const html = area(OPEN, { kind: "not-available" });
    expect([html.includes(DECISIONS_NOT_AVAILABLE), html.includes("Approve")]).toEqual([true, false]);
  });

  it("says calmly that an older API has no decisions, and offers none", () => {
    const html = area(OPEN, { kind: "not-available" });
    expect([html.includes(DECISIONS_NOT_AVAILABLE), html.includes("Approve")]).toEqual([true, false]);
  });

  it("names what came of a decision", () => {
    expect(decisionMessage({ kind: "unconfirmed" })).toBe(DECISION_UNCONFIRMED);
    expect(decisionMessage({ kind: "refused", message: "Made-up message." })).toBe("Made-up message.");
    expect(decisionMessage({ kind: "signed-out" })).toContain("Sign in again");
    expect(decisionMessage({ kind: "decided", claim: CLAIM })).toBeUndefined();
    expect(decisionMessage(undefined)).toBeUndefined();
  });

  it("draws the decision and the documents as two sections without keys of their own, so they never share one", () => {
    const props = {
      organisationId: 2,
      claim: OPEN,
      loadedAt: 0,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      onAttempt: () => 1,
      onDecided: () => undefined,
      onReload: () => undefined,
    };
    const sections = ClaimSections(props);
    const children: unknown = sections.props.children;
    expect(Array.isArray(children) && children.map((child: { key: unknown }) => child.key)).toEqual([null, null]);
    const html = renderToStaticMarkup(<ClaimSections {...props} />);
    for (const text of ["Decision", "Approve", "Documents"]) expect(html).toContain(text);
  });

  it("names a note that is too long instead of cutting it, counted without the spaces around it as the API does", () => {
    expect(checkNote("x".repeat(1_000))).toBeUndefined();
    expect(checkNote(`  \n${"x".repeat(1_000)}\t  `)).toBeUndefined();
    expect(checkNote(`  ${"x".repeat(1_001)}  `)).toBe("Keep the note to 1,000 characters; this has 1,001.");
    // An umbrella emoji is one code point and two UTF-16 units, and one character to PostgreSQL.
    expect(checkNote(`${"x".repeat(999)}\u{1F302}`)).toBeUndefined();
    expect(checkNote(`${"x".repeat(1_000)}\u{1F302}`)).toBe("Keep the note to 1,000 characters; this has 1,001.");
    expect(checkNote("x".repeat(1_234))).toBe("Keep the note to 1,000 characters; this has 1,234.");
  });

  it("checks the note again on each edit only while it is marked too long", () => {
    const tooLong = checkNote("x".repeat(1_001));
    expect(noteErrorAfterEdit(tooLong, "x".repeat(1_000))).toBeUndefined();
    expect(noteErrorAfterEdit(tooLong, "x".repeat(1_002))).toBe("Keep the note to 1,000 characters; this has 1,002.");
    // Typing does not raise the message before a decision was tried.
    expect(noteErrorAfterEdit(undefined, "x".repeat(1_002))).toBeUndefined();
  });

  describe("when the session is confirmed again and the claim loads again", () => {
    const key = "2 7";
    const shownOpen = { key, outcome: { kind: "loaded" as const, value: OPEN } };

    it("keeps the draft note of a claim that is still undecided: the sections keep their key and the form stays", () => {
      const reloaded = afterLoad(shownOpen, key, { kind: "loaded", value: { ...OPEN } }, true);
      expect(reloaded.outcome.kind === "loaded" && sectionsKey(2, reloaded.outcome.value.id)).toBe(sectionsKey(2, OPEN.id));
      const html = renderToStaticMarkup(
        <DecisionArea canDecide ownClaim={false} claim={OPEN} result={undefined} note="Made-up draft" sending={undefined} error={undefined} onNote={() => undefined} onDecide={() => undefined} />,
      );
      expect([html.includes("Made-up draft"), html.includes("Approve")]).toEqual([true, true]);
    });

    it("shows a decision made elsewhere and hides the buttons", () => {
      const decided = { ...OPEN, status: "rejected", decidedOn: "2026-08-02", decidedBy: "Jordan Made-up", decisionNote: "Made-up reason." };
      const reloaded = afterLoad(shownOpen, key, { kind: "loaded", value: decided }, true);
      expect(reloaded).toEqual({ key, outcome: { kind: "loaded", value: decided } });
      const details = renderToStaticMarkup(<ClaimDetails outcome={reloaded.outcome} />);
      for (const text of ["rejected", "2026-08-02", "Jordan Made-up", "Made-up reason."]) expect(details).toContain(text);
      expect(area(decided)).toBe("");
    });

    it("shows a loading error after someone decided first and the new load fails, instead of the open claim", () => {
      const loads = createClaimLoads();
      loads.conflict();
      const load = loads.begin();
      expect(load.keepOnFailure).toBe(false);
      expect(afterLoad(shownOpen, key, { kind: "failed" }, load.keepOnFailure)).toEqual({ key, outcome: { kind: "failed" } });
      loads.settled();
      expect(loads.begin().keepOnFailure).toBe(true);
      const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "failed" }} onRetry={() => undefined} />);
      for (const text of ["cannot be loaded right now", "Try again"]) expect(html).toContain(text);
    });

    describe("a load on its way while a decision is confirmed", () => {
      const decided = { ...OPEN, status: "approved", decidedOn: "2026-08-02", decidedBy: "Riley Made-up", decisionNote: null };
      /** The page's two steps: a load that came back, and a decision the API confirmed. */
      const page = () => {
        const loads = createClaimLoads();
        let shown: ShownClaim | undefined = shownOpen;
        return {
          loads,
          arrive: (load: ReturnType<typeof loads.begin>, outcome: Outcome<Claim>) => {
            loads.settled();
            if (load.isCurrent()) shown = afterLoad(shown, key, outcome, load.keepOnFailure);
          },
          decide: (claim: Claim) => {
            loads.decided();
            shown = { key, outcome: { kind: "loaded", value: claim } };
          },
          shown: () => shown,
        };
      };

      it("ignores the load when it arrives after the decision", () => {
        const { loads, arrive, decide, shown } = page();
        const load = loads.begin();
        decide(decided);
        arrive(load, { kind: "loaded", value: OPEN });
        expect(shown()?.outcome).toEqual({ kind: "loaded", value: decided });
      });

      it("lets the decision win when the load arrives before it", () => {
        const { loads, arrive, decide, shown } = page();
        const load = loads.begin();
        arrive(load, { kind: "loaded", value: OPEN });
        decide(decided);
        expect(shown()?.outcome).toEqual({ kind: "loaded", value: decided });
        const next = loads.begin();
        arrive(next, { kind: "loaded", value: decided });
        expect(shown()?.outcome).toEqual({ kind: "loaded", value: decided });
      });
    });

    it("keeps the claim, and so the draft, when the new load fails, but not for another claim or another answer", () => {
      expect(afterLoad(shownOpen, key, { kind: "failed" }, true)).toBe(shownOpen);
      expect(afterLoad(shownOpen, "2 8", { kind: "failed" }, true)).toEqual({ key: "2 8", outcome: { kind: "failed" } });
      expect(afterLoad(shownOpen, key, { kind: "signed-out" }, true)).toEqual({ key, outcome: { kind: "signed-out" } });
      expect(afterLoad(undefined, key, { kind: "failed" }, true)).toEqual({ key, outcome: { kind: "failed" } });
    });
  });

  it("shows who decided, when, and the note", () => {
    const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, decidedBy: "Jordan Made-up", decisionNote: "The made-up ticket checks out." } }} />);
    for (const text of ["approved", "2026-07-09", "Decided by", "Jordan Made-up", "Decision note", "The made-up ticket checks out."]) expect(html).toContain(text);
  });

  it("goes by the status: a decided claim without a day shows the day as not recorded, and still names nobody", () => {
    const noDay = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, status: "rejected", decidedOn: null, decidedBy: null, decisionNote: null } }} />);
    for (const text of [NOT_RECORDED, DECIDED_BEFORE_SIGN_IN]) expect(noDay).toContain(text);
    expect(noDay).not.toContain("Not yet");
    const olderNoDay = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, decidedOn: null } }} />);
    expect([olderNoDay.includes(NOT_RECORDED), olderNoDay.includes("Decided by")]).toEqual([true, false]);
  });

  it("shows who filed it after how it was reported, not recorded for an older claim, and no row for an older API", () => {
    const filed = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, filedBy: "Avery Made-up" } }} />);
    expect(filed).toContain("Filed by");
    expect(filed).toContain("Avery Made-up");
    expect(filed.indexOf("Reported through")).toBeLessThan(filed.indexOf("Filed by"));
    expect(filed.indexOf("Filed by")).toBeLessThan(filed.indexOf("Decided"));
    const before = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, filedBy: null } }} />);
    expect([before.includes("Filed by"), before.includes(NOT_RECORDED)]).toEqual([true, true]);
    const older = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: CLAIM }} />);
    expect([older.includes("Filed by"), older.includes(NOT_RECORDED)]).toEqual([false, false]);
  });

  it("says a seeded decision came before sign-in, and leaves the row out for an older API", () => {
    const seeded = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...CLAIM, decidedBy: null, decisionNote: null } }} />);
    expect([seeded.includes(DECIDED_BEFORE_SIGN_IN), seeded.includes("Decision note")]).toEqual([true, false]);
    const older = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: CLAIM }} />);
    expect([older.includes("Decided by"), older.includes("2026-07-09")]).toEqual([false, true]);
    const undecided = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: OPEN }} />);
    expect([undecided.includes("Decided by"), undecided.includes("Not yet")]).toEqual([false, true]);
  });
});

describe("what the role allows on the claim pages", () => {
  const OPEN: Claim = { ...CLAIM, status: "open", decidedOn: null, decidedBy: null, decisionNote: null, filedBy: "Taylor Example", filedById: 6 };
  const base: Session = { kind: "signed-in", name: "Riley Example", email: "riley@example.com", organisation: PUDDLE };
  const manager: Session = { ...base, role: "manager", permissions: ["claims.view", "claims.file", "documents.upload", "claims.decide"], personId: 2 };
  const adjuster: Session = { ...base, name: "Casey Example", email: "casey@example.com", role: "adjuster", permissions: ["claims.view", "claims.file", "documents.upload", "claims.decide"], personId: 7 };
  const handler: Session = { ...base, name: "Taylor Example", email: "taylor@example.com", role: "handler", permissions: ["claims.view", "claims.file", "documents.upload"], personId: 6 };
  const admin: Session = { ...base, name: "Drew Example", email: "drew@example.com", role: "admin", permissions: ["claims.view"], personId: 8 };
  const shown = firstPage({ kind: "loaded", value: { data: [], nextCursor: null } });
  const tools = (session: Session) =>
    renderToStaticMarkup(<ClaimListTools status={undefined} view={shown} canFile={allows(session, "claims.file")} onStatus={() => undefined} />);
  const decision = (session: Session, claim: Claim = OPEN, result?: DecisionResult) =>
    renderToStaticMarkup(
      <DecisionArea
        claim={claim}
        result={result}
        canDecide={allows(session, "claims.decide")}
        ownClaim={isOwnClaim(session, claim)}
        note=""
        sending={undefined}
        error={undefined}
        onNote={() => undefined}
        onDecide={() => undefined}
      />,
    );

  it("shows File a claim with claims.file and with an older API, and hides it without", () => {
    expect(tools(handler)).toContain("File a claim");
    expect(tools(base)).toContain("File a claim");
    expect(tools(admin)).not.toContain("File a claim");
  });

  it("says the role cannot file on the filing page, instead of the form", () => {
    expect(renderToStaticMarkup(<NewClaim organisation={PUDDLE} confirmedBy={admin} />)).toContain(CANNOT_FILE);
    for (const session of [handler, base]) expect(renderToStaticMarkup(<NewClaim organisation={PUDDLE} confirmedBy={session} />)).not.toContain(CANNOT_FILE);
  });

  it("offers the decision to an adjuster on someone else's claim", () => {
    expect(decision(adjuster)).toContain("Approve");
  });

  it("offers no decision to a handler or an admin", () => {
    expect(decision(handler, { ...OPEN, filedById: 3 })).toBe("");
    expect(decision(admin)).toBe("");
  });

  it("says someone else decides the person's own undecided claim, with no form", () => {
    const own = { ...OPEN, filedById: 2 };
    const html = decision(manager, own);
    expect([html.includes(OWN_CLAIM), html.includes("Approve")]).toEqual([true, false]);
    expect(decision(manager, { ...own, status: "approved", decidedBy: "Casey Example" })).toBe("");
  });

  it("hides the form after a not-permitted answer and shows the API's message", () => {
    const html = decision(adjuster, OPEN, { kind: "not-permitted", message: "Your role does not allow this." });
    expect([html.includes("Your role does not allow this."), html.includes("Approve")]).toEqual([true, false]);
    expect(offersDecision(OPEN, { kind: "not-permitted", message: "Made up." }, DECIDER)).toBe(false);
  });

  it("offers the decision with an older API, which sends no permissions and no filer id", () => {
    const { filedById: _id, ...older } = OPEN;
    expect(decision(base, older)).toContain("Approve");
  });

  it("keeps the held content when an older API's session is followed by one with a role that still allows it", () => {
    const held = holdThroughRecheck(undefined, base);
    const next = holdThroughRecheck(held, manager);
    expect(next?.owner).toBe(held?.owner);
    expect(next?.confirmedBy).toBe(manager);
    expect(allows(manager, "claims.decide")).toBe(true);
  });

  it("keeps the held content when a session with a role is followed by an older API's", () => {
    const held = holdThroughRecheck(undefined, manager);
    const next = holdThroughRecheck(held, base);
    expect(next?.owner).toBe(held?.owner);
    expect(next?.confirmedBy).toBe(base);
  });

  it("hides the form when a later session loses the permission", () => {
    const held = holdThroughRecheck(undefined, manager);
    const demoted: Session = { ...manager, role: "admin", permissions: ["claims.view"] };
    const next = holdThroughRecheck(held, demoted);
    expect(next?.owner).toBe(held?.owner);
    if (next === undefined) throw new Error("Nothing held.");
    expect(decision(next.confirmedBy)).toBe("");
    expect(renderToStaticMarkup(<NewClaim organisation={PUDDLE} confirmedBy={next.confirmedBy} />)).toContain(CANNOT_FILE);
  });

  it("still starts afresh for another person or organisation", () => {
    const held = holdThroughRecheck(undefined, manager);
    expect(holdThroughRecheck(held, adjuster)?.owner).not.toBe(held?.owner);
    expect(holdThroughRecheck(held, { ...manager, organisation: { id: 1, name: "Umbrella & Sons" } })?.owner).not.toBe(held?.owner);
  });
});
