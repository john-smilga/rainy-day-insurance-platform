import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimKey, Navigation, OverviewArea } from "./App";
import {
  afterLoad,
  checkNote,
  noteErrorAfterEdit,
  createClaimLoads,
  ClaimSections,
  SectionStack,
  blockedApproval,
  DecisionForm,
  ownerFilterFor,
  OWNER_FILTER_NOT_AVAILABLE,
  UNASSIGNED,
  UNKNOWN_OWNER,
  type DraftNote,
  draftFor,
  versionToSend,
  detailsToReview,
  DETAILS_TO_REVIEW,
  heldAfterChange,
  waitAfterConditionChange,
  searchOf,
  SHOW_EVERY_OWNER,
  SHOW_EVERY_STAGE,
  STAGE_FILTER_NOT_AVAILABLE,
  listAddresses,
  UNKNOWN_STAGE,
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
import { OwnerArea, RELOADING_CLAIM, sectionsReloading, settleAnswer } from "./owner-section";
import {
  ALREADY_DECIDED,
  claimsAddress,
  type Claim,
  DECISION_UNCONFIRMED,
  type DecisionResult,
  DECISIONS_NOT_AVAILABLE,
  DETAILS_CHANGED_BEFORE_DECISION,
  OLDER_API_DECISION,
  firstPage,
  INCIDENT_NOT_AVAILABLE,
  type ListView,
  loadClaims,
  ownerFromSearch,
  stageFromSearch,
  statusFromSearch,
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
    ["/condition-library", { kind: "condition-library" }],
    ["/condition-library/", { kind: "condition-library" }],
    ["/condition-library/7", { kind: "home" }],
    ["/tasks", { kind: "tasks" }],
    ["/tasks/", { kind: "tasks" }],
    ["/tasks/7", { kind: "home" }],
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

  it("links to the tasks, before the claims, only for a person with an organisation", () => {
    const member = { kind: "signed-in", name: "Riley Example", organisation: PUDDLE, permissions: ["claims.view"] } as const;
    const html = draw(member);
    expect(html).toContain("My tasks");
    expect(html.indexOf('href="/tasks"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="/tasks"')).toBeLessThan(html.indexOf('href="/claims"'));
    for (const session of ["loading", { kind: "signed-out" }, { kind: "signed-in", name: "Riley Example" }, { kind: "signed-in", name: "Riley Example", organisation: null }] as const) {
      expect(draw(session)).not.toContain('href="/tasks"');
    }
    expect(renderToStaticMarkup(<Navigation page={{ kind: "tasks" }} session={member} />)).toMatch(/data-current="true"[^>]*href="\/tasks"|href="\/tasks"[^>]*data-current="true"/);
    expect(draw(member)).not.toMatch(/data-current="true"[^>]*href="\/tasks"|href="\/tasks"[^>]*data-current="true"/);
  });

  it("links to the condition library only for a person with an organisation who may change it", () => {
    const keeper = { kind: "signed-in", name: "Jordan Example", organisation: PUDDLE, permissions: ["claims.view", "library.manage"] } as const;
    expect(draw(keeper)).toContain('href="/condition-library"');
    expect(draw(keeper)).toContain("Condition library");
    for (const session of [
      "loading",
      { kind: "signed-out" },
      { ...keeper, permissions: ["claims.view", "conditions.manage"] },
      { ...keeper, organisation: null },
      { kind: "signed-in", name: "Jordan Example", permissions: ["library.manage"] },
    ] as const) {
      expect(draw(session)).not.toContain('href="/condition-library"');
    }
    expect(renderToStaticMarkup(<Navigation page={{ kind: "condition-library" }} session={keeper} />)).toMatch(/data-current="true"[^>]*href="\/condition-library"|href="\/condition-library"[^>]*data-current="true"/);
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

describe("the stage in the claim list", () => {
  const STAGED: Claim = { ...CLAIM, stage: "paying" };
  const table = (claims: Claim[]) => renderToStaticMarkup(<ClaimTable view={{ kind: "shown", claims, nextCursor: null, more: "idle" }} onLoadMore={() => undefined} />);

  it("shows the stage column after the status with each stage in words, and leaves it out for an older API", () => {
    const html = table([STAGED, { ...STAGED, id: 8, stage: "gathering_evidence" }]);
    for (const text of [">Stage<", ">Paying<", ">Gathering evidence<"]) expect(html).toContain(text);
    expect(html.indexOf(">Status<")).toBeLessThan(html.indexOf(">Stage<"));
    expect(table([CLAIM])).not.toContain(">Stage<");
  });

  it("shows unknown for a row of an older API on a page mixed with newer rows", () => {
    const html = table([STAGED, CLAIM]);
    const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((row) => row[1] ?? "");
    expect(rows[0]).toContain(">Paying<");
    expect(rows[1]).toContain(`>${UNKNOWN_STAGE}<`);
  });

  it("says filtering by stage is not available, and offers to show every stage", () => {
    const view: ListView = { kind: "stage-filter-not-available" };
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} />)).toContain(STAGE_FILTER_NOT_AVAILABLE);
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} onClearStage={() => undefined} />)).toMatch(new RegExp(`<button[^>]*>.*${SHOW_EVERY_STAGE}</button>`));
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} />)).not.toContain(SHOW_EVERY_STAGE);
  });

  it("offers every stage in the stage select, with the chosen one selected", () => {
    const html = renderToStaticMarkup(
      <ClaimListTools status={undefined} owner={undefined} stage="in_review" view={{ kind: "loading" }} canFile={false} canOwn onStatus={() => undefined} onOwner={() => undefined} onStage={() => undefined} />,
    );
    for (const text of [">Stage<", "Every stage", 'value="filed"', 'value="gathering_evidence"', 'value="paying"', 'value="closed"', ">Gathering evidence<"]) expect(html).toContain(text);
    expect(html).toMatch(/<option value="in_review" selected="">In review<\/option>/);
  });

  it("keeps the other two filters when any one of them changes or is cleared", () => {
    const read = (address: string) => [statusFromSearch(searchOf(address)), ownerFromSearch(searchOf(address)), stageFromSearch(searchOf(address))];
    const addresses = listAddresses({ status: "approved", owner: "mine", stage: "paying" });
    expect(read(addresses.status("rejected"))).toEqual(["rejected", "mine", "paying"]);
    expect(read(addresses.status(""))).toEqual([undefined, "mine", "paying"]);
    expect(read(addresses.owner("unassigned"))).toEqual(["approved", "unassigned", "paying"]);
    expect(read(addresses.owner(""))).toEqual(["approved", undefined, "paying"]);
    expect(read(addresses.stage("closed"))).toEqual(["approved", "mine", "closed"]);
    expect(read(addresses.stage(""))).toEqual(["approved", "mine", undefined]);
    expect(read(addresses.clearOwner)).toEqual(["approved", undefined, "paying"]);
    expect(read(addresses.clearStage)).toEqual(["approved", "mine", undefined]);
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

  it("reads the incident details only when the form asks for them, and names each one that is wrong", () => {
    const fields = { policyNumber: "RD-00000001", description: "Made up", amount: "10" };
    const incident = { incidentOn: "2026-12-20", incidentPlace: " Rainport ferry terminal ", cause: "travel_disruption" };
    expect(readForm(form({ ...fields, ...incident }))).toEqual({ ok: true, claim: { policyNumber: "RD-00000001", description: "Made up", amountCents: 1_000 } });
    expect(readForm(form({ ...fields, ...incident }), true, "2026-12-21")).toEqual({
      ok: true,
      claim: { policyNumber: "RD-00000001", description: "Made up", amountCents: 1_000, incident: { ...incident, incidentPlace: "Rainport ferry terminal" } },
    });
    expect(readForm(form({ ...fields, amount: "x", incidentOn: "2026-12-22", incidentPlace: "", cause: "" }), true, "2026-12-21")).toEqual({
      ok: false,
      errors: { amountCents: expect.any(String), incidentOn: expect.any(String), incidentPlace: expect.any(String), cause: expect.any(String) },
    });
  });

  it("asks for the incident details only from an API that files them", () => {
    const asked = renderToStaticMarkup(<ClaimForm sending={false} errors={{}} incidentFields today="2026-12-21" onSubmit={() => undefined} />);
    for (const name of ["incidentOn", "incidentPlace", "cause"]) expect(asked).toContain(`name="${name}"`);
    expect(asked).toContain('max="2026-12-21"');
    const older = renderToStaticMarkup(<ClaimForm sending={false} errors={{}} onSubmit={() => undefined} />);
    for (const name of ["incidentOn", "incidentPlace", "cause"]) expect(older).not.toContain(`name="${name}"`);
  });

  it("says nothing was filed when the API no longer files with incident details, and keeps the form with what was typed", () => {
    const html = renderToStaticMarkup(<ClaimForm sending={false} errors={{}} incidentFields incidentNotAvailable onSubmit={() => undefined} />);
    expect(html).toContain(INCIDENT_NOT_AVAILABLE);
    // The inputs are the browser's own, so what was typed stays in them; the form is still there to send again.
    expect(html).toMatch(/<textarea[^>]*name="description"/);
    expect(html).not.toMatch(/<input[^>]*name="incidentPlace"[^>]*value=/);
    expect(html).toContain("File the claim");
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
    const tools = renderToStaticMarkup(<ClaimListTools status={undefined} owner={undefined} view={firstPage(outcome)} canFile canOwn onStatus={() => undefined} onOwner={() => undefined} />);
    expect(tools).not.toContain("File a claim");
    expect(filingAccess(outcome)).toEqual({ kind: "message", text: "Claims are not available yet." });
  });

  it("offers both once the list has answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], nextCursor: null })));
    const outcome = await loadClaims(PUDDLE.id, { limit: 1 }, new AbortController().signal);
    expect(renderToStaticMarkup(<ClaimListTools status={undefined} owner={undefined} view={firstPage(outcome)} canFile canOwn onStatus={() => undefined} onOwner={() => undefined} />)).toContain("File a claim");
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
    expect(decisionMessage({ kind: "conditions-open", message: "Clear or waive every blocking condition before approving this claim." })).toBe(
      "Clear or waive every blocking condition before approving this claim.",
    );
  });

  it("draws the incident details, the stage, the owner, the decision, the documents, the notes and the history as sections without keys of their own, so they never share one", () => {
    const props = {
      organisationId: 2,
      claim: { ...OPEN, ownerId: null, owner: null },
      loadedAt: 0,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      canOwn: true,
      canAssign: false,
      canEdit: false,
      canStage: false,
      canClose: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      note: "",
      onNote: () => undefined,
    };
    const sections = SectionStack({ ...props, busy: false, onBusy: () => undefined });
    const children: unknown = sections.props.children;
    expect(Array.isArray(children) && children.map((child: { key: unknown }) => child.key)).toEqual([null, null, null, null, null, null, null, null]);
    const html = renderToStaticMarkup(<ClaimSections {...props} />);
    for (const text of ["Owner", "Take this claim", "Decision", "Approve", "Documents", "Notes", "History"]) expect(html).toContain(text);
    expect(html.indexOf("Take this claim")).toBeLessThan(html.indexOf("Approve"));
    // The history comes last, below the documents, and follows every load of the claim.
    expect(html.indexOf(">Documents<")).toBeLessThan(html.indexOf(">Notes<"));
    expect(html.indexOf(">Notes<")).toBeLessThan(html.indexOf(">History<"));
    expect(Array.isArray(children) && children.at(-1)?.props).toEqual({ organisationId: 2, claimId: OPEN.id, loadedAt: 0, pending: false, uploads: 0 });
    // A confirmed upload counts one more, which the history follows.
    const onUploaded = () => undefined;
    const counted = SectionStack({ ...props, busy: false, onBusy: () => undefined, uploads: 2, onUploaded });
    const parts: unknown = counted.props.children;
    expect(Array.isArray(parts) && [parts.at(-3)?.props.onUploaded, parts.at(-1)?.props.uploads]).toEqual([onUploaded, 2]);
    // The history holds a downloaded file while the session is checked again, as the documents do.
    const checking = SectionStack({ ...props, pending: true, busy: false, onBusy: () => undefined });
    const held: unknown = checking.props.children;
    expect(Array.isArray(held) && [held.at(-3)?.props.pending, held.at(-1)?.props.pending]).toEqual([true, true]);
  });

  it("draws the notes between the documents and the history, with the permission of the person, and counts a confirmed note as an upload", () => {
    const props = {
      organisationId: 2,
      claim: { ...OPEN, ownerId: null, owner: null },
      loadedAt: 5,
      pending: false,
      canDecide: false,
      ownClaim: false,
      canUpload: false,
      canOwn: false,
      canAssign: false,
      canEdit: false,
      canStage: false,
      canClose: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      note: "",
      onNote: () => undefined,
    };
    let counted = 0;
    const notesOf = (extra: { canAddNotes?: boolean }) => {
      const children: unknown = SectionStack({ ...props, ...extra, busy: false, onBusy: () => undefined, onUploaded: () => (counted += 1) }).props.children;
      return Array.isArray(children) ? children.at(-2) : undefined;
    };
    expect(notesOf({ canAddNotes: true })?.props).toMatchObject({ organisationId: 2, claimId: OPEN.id, loadedAt: 5, canAdd: true });
    expect(notesOf({})?.props.canAdd).toBe(false);
    // The draft is the page's, passed down, so it stays while the sections are gone for a while.
    const kept = { body: "Made-up kept note", target: { id: 11, author: "Avery Made-up", createdAt: "2026-12-20T15:00:00.000Z" } };
    const onNoteDraft = () => undefined;
    const children: unknown = SectionStack({ ...props, noteDraft: kept, onNoteDraft, busy: false, onBusy: () => undefined }).props.children;
    expect(Array.isArray(children) && [children.at(-2)?.props.draft, children.at(-2)?.props.onDraft]).toEqual([kept, onNoteDraft]);
    expect(notesOf({})?.props.draft).toEqual({ body: "", target: null });
    notesOf({ canAddNotes: true })?.props.onAdded();
    expect(counted).toBe(1);
  });

  it("turns Approve off while blocking conditions are open, with the reason, and keeps Reject on", () => {
    const form = (openBlocking?: number) =>
      renderToStaticMarkup(<DecisionForm note="" sending={undefined} error={undefined} onNote={() => undefined} onDecide={() => undefined} openBlocking={openBlocking} />);
    const approve = (html: string) => html.match(/<button([^>]*)>(?:(?!<\/button>).)*Approve</)?.[1] ?? "";
    const reject = (html: string) => html.match(/<button([^>]*)>(?:(?!<\/button>).)*Reject</)?.[1] ?? "";
    const one = form(1);
    expect(one).toContain("Approve is off while 1 blocking condition is open. Clear or waive it first.");
    expect([/ disabled=""/.test(approve(one)), / disabled=""/.test(reject(one))]).toEqual([true, false]);
    expect(form(2)).toContain("Approve is off while 2 blocking conditions are open. Clear or waive them first.");
    for (const html of [form(0), form()]) {
      expect(html).not.toContain("Approve is off");
      expect(/ disabled=""/.test(approve(html))).toBe(false);
    }
    expect([blockedApproval(undefined), blockedApproval(0)]).toEqual([undefined, undefined]);
  });

  it("passes the claim's count of open blocking conditions to the form", () => {
    const html = renderToStaticMarkup(
      <DecisionArea canDecide ownClaim={false} claim={{ ...OPEN, openBlockingConditions: 1 }} result={undefined} note="" sending={undefined} error={undefined} onNote={() => undefined} onDecide={() => undefined} />,
    );
    expect(html).toContain("Approve is off while 1 blocking condition is open.");
  });

  it("keeps the message of an approval refused for open conditions until a claim loaded after the answer", () => {
    const refused = { kind: "conditions-open" as const, message: "Clear or waive every blocking condition before approving this claim." };
    expect(resultAfterLoad(refused, OPEN, 2, 3)).toEqual(refused);
    expect(resultAfterLoad(refused, OPEN, 3, 3)).toBeUndefined();
  });

  it("draws the conditions after the owner and before the decision, with the permissions of the person", () => {
    const props = {
      organisationId: 2,
      claim: { ...OPEN, ownerId: null, owner: null, openBlockingConditions: 0 },
      loadedAt: 0,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      canOwn: true,
      canAssign: false,
      canEdit: false,
      canStage: false,
      canClose: false,
      canManage: true,
      canClear: false,
      canWaive: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      note: "",
      onNote: () => undefined,
    };
    const children: unknown = SectionStack({ ...props, busy: false, onBusy: () => undefined }).props.children;
    const conditions = Array.isArray(children) ? children[3] : undefined;
    expect(conditions?.props).toMatchObject({ canManage: true, canClear: false, canWaive: false, claim: props.claim, loadedAt: 0 });
    const html = renderToStaticMarkup(<ClaimSections {...props} />);
    expect(html.indexOf(">Owner<")).toBeLessThan(html.indexOf(">Conditions<"));
    expect(html.indexOf(">Conditions<")).toBeLessThan(html.indexOf(">Decision<"));
  });

  it("holds every change after a confirmed change of a condition until the claim loaded again arrives, and shows a failed load", () => {
    const loads = createClaimLoads();
    const shownAt = loads.begin().started;
    const answered = loads.answered(loads.attempt());
    const waiting = waitAfterConditionChange(answered);
    expect(waiting.reloading).toBe("after-change");
    expect(sectionsReloading(waiting.at, shownAt)).toBe(true);
    // The page's own reload path: the claim loaded again must not keep the old one when it fails.
    loads.conflict();
    const reload = loads.begin();
    expect(reload.keepOnFailure).toBe(false);
    const shown = { key: "2 7", outcome: { kind: "loaded" as const, value: OPEN }, startedAt: shownAt };
    expect(afterLoad(shown, "2 7", { kind: "failed" }, reload.keepOnFailure, reload.started).outcome).toEqual({ kind: "failed" });
    expect(sectionsReloading(waiting.at, reload.started)).toBe(false);
  });

  it("draws the incident details first, with Edit only for a role that may correct them", () => {
    const props = {
      organisationId: 2,
      claim: { ...OPEN, ownerId: null, owner: null, detailsVersion: 1, incidentOn: null, incidentPlace: null, cause: null },
      loadedAt: 0,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      canOwn: true,
      canAssign: false,
      canStage: false,
      canClose: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      note: "",
      onNote: () => undefined,
    };
    const html = renderToStaticMarkup(<ClaimSections {...props} canEdit />);
    expect(html.indexOf("Incident details")).toBeGreaterThan(-1);
    expect(html.indexOf("Incident details")).toBeLessThan(html.indexOf(">Owner<"));
    // The stage comes after the incident details and before the owner.
    const staged = renderToStaticMarkup(<ClaimSections {...props} claim={{ ...props.claim, stage: "filed" }} canEdit canStage />);
    expect(staged.indexOf("Incident details")).toBeLessThan(staged.indexOf(">Stage<"));
    expect(staged.indexOf(">Stage<")).toBeLessThan(staged.indexOf(">Owner<"));
    expect(staged).toContain("Move to Gathering evidence");
    expect(html).toMatch(/>Edit</);
    expect(renderToStaticMarkup(<ClaimSections {...props} canEdit={false} />)).not.toContain("Incident details");
  });

  it("says the incident details changed before a decision, keeps it through the reload of an undecided claim, and still offers to decide", () => {
    const changed: DecisionResult = { kind: "details-changed" };
    expect(decisionMessage(changed)).toBe(DETAILS_CHANGED_BEFORE_DECISION);
    expect(resultAfterLoad(changed, OPEN, 9, 1)).toBe(changed);
    expect(resultAfterLoad(changed, { ...OPEN, status: "approved" }, 9, 1)).toBe(changed);
    expect(offersDecision(OPEN, changed, DECIDER)).toBe(true);
    const html = area(OPEN, changed);
    expect([html.includes(DETAILS_CHANGED_BEFORE_DECISION), html.includes("Approve")]).toEqual([true, true]);
  });

  it("says the API is older after a decision it could not read, and keeps the note and the form", () => {
    const older: DecisionResult = { kind: "older-api" };
    expect(decisionMessage(older)).toBe(OLDER_API_DECISION);
    expect(offersDecision(OPEN, older, DECIDER)).toBe(true);
    const html = renderToStaticMarkup(
      <DecisionArea canDecide ownClaim={false} claim={OPEN} result={older} note="Made-up kept note" sending={undefined} error={undefined} onNote={() => undefined} onDecide={() => undefined} />,
    );
    expect([html.includes(OLDER_API_DECISION), html.includes("Made-up kept note</textarea>")]).toEqual([true, true]);
  });

  it("asks to review incident details newer than the draft before deciding, and sends the version the draft stands on", () => {
    expect([detailsToReview({ detailsVersion: 3 }, 2), detailsToReview({ detailsVersion: 3 }, undefined), detailsToReview({ detailsVersion: 3 }, 3), detailsToReview({}, 2)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([versionToSend({ detailsVersion: 3 }, 3), versionToSend({ detailsVersion: 3 }, 2), versionToSend({}, 2)]).toEqual([3, 2, undefined]);
    const props = { claim: { ...OPEN, detailsVersion: 3 }, result: undefined, canDecide: true, ownClaim: false, note: "Made-up draft", sending: undefined, error: undefined, onNote: () => undefined, onDecide: () => undefined };
    const asked = renderToStaticMarkup(<DecisionArea {...props} review onReviewed={() => undefined} />);
    expect(asked).toContain(DETAILS_TO_REVIEW);
    expect(asked).toContain("I have reviewed them");
    // Approve and reject are locked; the button that accepts the newer details is not.
    expect(asked.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(asked.match(/<button/g)).toHaveLength(3);
    expect(asked).toContain("Made-up draft</textarea>");
    const reviewed = renderToStaticMarkup(<DecisionArea {...props} review={false} />);
    expect(reviewed).not.toContain(DETAILS_TO_REVIEW);
    expect(reviewed).not.toMatch(/<button[^>]*disabled=""/);
  });

  it("asks for the review in the sections when the draft stands on an older version, and moves it along with the person's own correction", () => {
    const seen: (number | undefined)[] = [];
    const props = {
      organisationId: 2,
      claim: { ...OPEN, ownerId: null, owner: null, detailsVersion: 3, incidentOn: null, incidentPlace: null, cause: null },
      loadedAt: 0,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      canOwn: true,
      canAssign: false,
      canEdit: true,
      canStage: false,
      canClose: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      note: "",
      onNote: () => undefined,
      onSeenVersion: (version: number | undefined) => seen.push(version),
    };
    expect(renderToStaticMarkup(<ClaimSections {...props} seenVersion={2} />)).toContain(DETAILS_TO_REVIEW);
    expect(renderToStaticMarkup(<ClaimSections {...props} seenVersion={3} />)).not.toContain(DETAILS_TO_REVIEW);
    const details = (seenVersion: number) => {
      const children: unknown = SectionStack({ ...props, seenVersion, busy: false, onBusy: () => undefined }).props.children;
      return Array.isArray(children) ? children[0] : undefined;
    };
    // Saved from version 3 to 4 while the draft stood on 3: it now stands on 4. A draft on an older version stays.
    details(3).props.onSaved(3, 4);
    details(2).props.onSaved(3, 4);
    expect(seen).toEqual([4]);
  });

  it("disables the decision while another change of the claim is on its way", () => {
    const html = renderToStaticMarkup(
      <DecisionArea canDecide ownClaim={false} claim={OPEN} result={undefined} note="" sending={undefined} busy error={undefined} onNote={() => undefined} onDecide={() => undefined} />,
    );
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain("Approving…");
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
            const attemptAt = loads.attempt();
            const answered = loads.answered(attemptAt);
            if (answered.current) shown = { key, outcome: { kind: "loaded", value: claim } };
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
    renderToStaticMarkup(<ClaimListTools
        status={undefined}
        owner={undefined}
        view={shown}
        canFile={allows(session, "claims.file")}
        canOwn={allows(session, "claims.own")}
        onStatus={() => undefined}
        onOwner={() => undefined}
      />);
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

describe("the owner of a claim on the pages", () => {
  const OWNED: Claim = { ...CLAIM, status: "open", decidedOn: null, owner: "Avery Made-up", ownerId: 3, assignedBy: "Jordan Made-up", assignedOn: "2026-12-20" };
  const table = (claims: Claim[]) => renderToStaticMarkup(<ClaimTable view={{ kind: "shown", claims, nextCursor: null, more: "idle" }} onLoadMore={() => undefined} />);

  it("shows the owner column with the name or unassigned, and leaves it out for an older API", () => {
    const html = table([OWNED, { ...OWNED, id: 8, owner: null, ownerId: null }]);
    for (const text of ["<th", "Owner", "Avery Made-up", UNASSIGNED]) expect(html).toContain(text);
    expect(html.indexOf("Status")).toBeLessThan(html.indexOf(">Owner<"));
    expect(table([CLAIM])).not.toContain(">Owner<");
  });

  it("shows unknown, not unassigned, for a row of an older API on a page mixed with newer rows", () => {
    const html = table([OWNED, { ...OWNED, id: 8, owner: null, ownerId: null }, CLAIM]);
    const cells = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((row) => [UNKNOWN_OWNER, UNASSIGNED, "Avery Made-up"].find((text) => row[1]?.includes(`>${text}<`)));
    expect(cells).toEqual(["Avery Made-up", UNASSIGNED, UNKNOWN_OWNER]);
  });

  it("stacks the filters and the filing button on a narrow screen and puts them in a row from the sm breakpoint", () => {
    const html = renderToStaticMarkup(
      <ClaimListTools status={undefined} owner={undefined} view={{ kind: "loading" }} canFile canOwn onStatus={() => undefined} onOwner={() => undefined} />,
    );
    expect(html).toMatch(/^<div class="[^"]*\bflex-col\b[^"]*\bsm:flex-row\b[^"]*"><div class="[^"]*\bflex-col\b[^"]*\bsm:flex-row\b/);
    expect(html.match(/w-full sm:w-48/g)).toHaveLength(3);
    expect(html).not.toMatch(/class="w-48/);
  });

  it("locks every change of the claim and says the claim is loading while it is loaded again after someone changed the owner", () => {
    const base = {
      organisationId: 2,
      claim: { ...OWNED, ownerId: null, owner: null, decidedBy: null, decisionNote: null },
      loadedAt: 4,
      pending: false,
      canDecide: true,
      ownClaim: false,
      canUpload: true,
      canOwn: true,
      canAssign: false,
      canEdit: false,
      canStage: false,
      canClose: false,
      personId: 6,
      onAttempt: () => 1,
      onAnswered: () => ({ at: 2, current: true }),
      onChanged: () => undefined,
      onReload: () => undefined,
      onBusy: () => undefined,
      note: "Made-up draft note",
      onNote: () => undefined,
    };
    const waiting = renderToStaticMarkup(<SectionStack {...base} busy reloading="after-conflict" />);
    expect(waiting).toContain(RELOADING_CLAIM);
    expect(waiting.match(/<button[^>]*disabled=""/g)).toHaveLength(3);
    // The draft note comes from the page, so it is there again whenever the sections are.
    expect(waiting).toContain("Made-up draft note</textarea>");
    const free = renderToStaticMarkup(<SectionStack {...base} busy={false} reloading={undefined} />);
    expect([free.includes(RELOADING_CLAIM), /<button[^>]*disabled=""/.test(free)]).toEqual([false, false]);
  });

  it("after someone decided first, keeps the owner actions locked until the claim loaded again arrives", () => {
    const loads = createClaimLoads();
    const shownAt = loads.begin().started;
    const attempt = loads.attempt();
    let waitingFor: number | undefined;
    let reloadAt = shownAt;
    settleAnswer(true, loads.answered(attempt), {
      onBusy: () => undefined,
      onConflict: (at) => {
        waitingFor = at;
      },
      onReload: () => {
        loads.conflict();
        reloadAt = loads.begin().started;
      },
    });
    const draw = (loadedAt: number) => {
      const reloading = sectionsReloading(waitingFor, loadedAt);
      return renderToStaticMarkup(
        <OwnerArea claim={{ ...OWNED, ownerId: null, owner: null }} canOwn canAssign={false} owners={undefined} draft={{ seenOwnerId: null, chosen: null }} sending={false} busy={reloading} reloading={reloading ? "after-conflict" : undefined} result={undefined} onTake={() => undefined} onChoose={() => undefined} onSave={() => undefined} />,
      );
    };
    expect(draw(shownAt)).toMatch(/<button[^>]*disabled=""[^>]*>.*Take this claim/);
    expect(draw(shownAt)).toContain(RELOADING_CLAIM);
    expect(draw(reloadAt)).not.toMatch(/disabled=""/);
    expect(draw(reloadAt)).not.toContain(RELOADING_CLAIM);
  });

  it("after a confirmed change that a newer load overtook, keeps every change locked until a claim loaded after the answer arrives", () => {
    const loads = createClaimLoads();
    loads.begin();
    const attempt = loads.attempt();
    // A session check loads the claim again while the change is on its way.
    const recheckAt = loads.begin().started;
    const answered = loads.answered(attempt);
    expect(answered.current).toBe(false);
    const held = heldAfterChange(answered);
    expect(sectionsReloading(held, recheckAt)).toBe(true);
    loads.conflict();
    expect(sectionsReloading(held, loads.begin().started)).toBe(false);
    expect(heldAfterChange({ at: 9, current: true })).toBeUndefined();
  });

  it("keeps a draft note for its claim alone, above the sections, so a failed reload and a retry do not lose it", () => {
    const draft: DraftNote = { key: sectionsKey(2, 7), note: "Made-up draft", version: 2 };
    // The same draft object for its own claim, even once the details moved on: its version stays until reviewed.
    expect(draftFor(draft, sectionsKey(2, 7), { detailsVersion: 3 })).toBe(draft);
    expect(draftFor(draft, sectionsKey(2, 8), { detailsVersion: 3 })).toEqual({ key: sectionsKey(2, 8), note: "", version: 3 });
    expect(draftFor(draft, sectionsKey(3, 7), {})).toEqual({ key: sectionsKey(3, 7), note: "", version: undefined });
    expect(draftFor(undefined, sectionsKey(2, 7), { detailsVersion: 1 })).toEqual({ key: sectionsKey(2, 7), note: "", version: 1 });
  });

  it("offers to clear the owner filter when it is not available", () => {
    const view: ListView = { kind: "owner-filter-not-available" };
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} onClearOwner={() => undefined} />)).toMatch(new RegExp(`<button[^>]*>.*${SHOW_EVERY_OWNER}</button>`));
    expect(renderToStaticMarkup(<ClaimTable view={view} onLoadMore={() => undefined} />)).not.toContain(SHOW_EVERY_OWNER);
  });

  it("reads both filters back from the address it writes, so dropping one drops it everywhere", () => {
    const read = (address: string) => [statusFromSearch(searchOf(address)), ownerFromSearch(searchOf(address))];
    expect(read(claimsAddress("open", "mine"))).toEqual(["open", "mine"]);
    expect(read(claimsAddress("open"))).toEqual(["open", undefined]);
    expect(read(claimsAddress(undefined))).toEqual([undefined, undefined]);
    expect(searchOf("/claims")).toBe("");
  });

  it("says filtering by owner is not available when the API did not apply it", () => {
    expect(renderToStaticMarkup(<ClaimTable view={{ kind: "owner-filter-not-available" }} onLoadMore={() => undefined} />)).toContain(OWNER_FILTER_NOT_AVAILABLE);
  });

  it("offers Mine only to a role that can own claims, and reads it as no filter for anyone else", () => {
    const tools = (canOwn: boolean) =>
      renderToStaticMarkup(
        <ClaimListTools status={undefined} owner={undefined} view={{ kind: "loading" }} canFile={false} canOwn={canOwn} onStatus={() => undefined} onOwner={() => undefined} />,
      );
    expect(tools(true)).toContain('value="mine"');
    expect(tools(false)).not.toContain('value="mine"');
    for (const html of [tools(true), tools(false)]) for (const text of ["Anyone", 'value="unassigned"']) expect(html).toContain(text);
    expect(ownerFilterFor("mine", false)).toBeUndefined();
    expect(ownerFilterFor("mine", true)).toBe("mine");
    expect(ownerFilterFor("unassigned", false)).toBe("unassigned");
  });

  it("shows the owner after who filed it, and who changed it on which day only when someone did", () => {
    const html = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...OWNED, filedBy: "Taylor Made-up" } }} />);
    expect(html.indexOf("Filed by")).toBeLessThan(html.indexOf(">Owner<"));
    for (const text of ["Avery Made-up", "Owner changed", "Jordan Made-up on 2026-12-20"]) expect(html).toContain(text);
    const never = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...OWNED, owner: null, ownerId: null, assignedBy: null, assignedOn: null } }} />);
    expect([never.includes(UNASSIGNED), never.includes("Owner changed")]).toEqual([true, false]);
    const older = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: CLAIM }} />);
    expect([older.includes(">Owner<"), older.includes("Owner changed")]).toEqual([false, false]);
  });

  it("shows the day of a change of owner that names nobody, with Unknown for who made it", () => {
    const nobody = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...OWNED, assignedBy: null } }} />);
    expect(nobody).toContain("Unknown on 2026-12-20");
    const neither = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: { ...OWNED, assignedBy: null, assignedOn: null } }} />);
    expect(neither).not.toContain("Owner changed");
    // An older API without owners names no change either, whatever else it sends.
    const { ownerId: _ownerId, ...withoutOwner } = OWNED;
    const older = renderToStaticMarkup(<ClaimDetails outcome={{ kind: "loaded", value: withoutOwner }} />);
    expect(older).not.toContain("Owner changed");
  });
});

describe("the loads of a claim page with changes of owner", () => {
  it("moves the generation on with every load", () => {
    const loads = createClaimLoads();
    const first = loads.begin();
    const second = loads.begin();
    expect(second.started).toBeGreaterThan(first.started);
    expect([first.isCurrent(), second.isCurrent()]).toEqual([false, true]);
  });

  it("drops an assignment's answer when a load started while it ran, so the page loads the claim again", () => {
    const loads = createClaimLoads();
    const attemptAt = loads.attempt();
    const during = loads.begin();
    const answered = loads.answered(attemptAt);
    expect(answered.current).toBe(false);
    expect(during.isCurrent()).toBe(false);
  });

  it("keeps an assignment's answer when nothing happened meanwhile, and the load from before it is stale", () => {
    const loads = createClaimLoads();
    const before = loads.begin();
    const attemptAt = loads.attempt();
    const answered = loads.answered(attemptAt);
    expect(answered).toEqual({ at: attemptAt + 1, current: true });
    expect(before.isCurrent()).toBe(false);
  });

  it("drops an assignment's answer that arrives after a later decision's answer", () => {
    const loads = createClaimLoads();
    const assignAt = loads.attempt();
    const decideAt = loads.attempt();
    expect(loads.answered(decideAt).current).toBe(true);
    expect(loads.answered(assignAt).current).toBe(false);
  });

  it.each(["decision", "assignment"])("keeps the warning of an unconfirmed %s for a load that started while it ran", () => {
    const loads = createClaimLoads();
    const attemptAt = loads.attempt();
    const during = loads.begin();
    const { at } = loads.answered(attemptAt);
    expect(during.isCurrent()).toBe(false);
    expect(resultAfterLoad({ kind: "unconfirmed" }, { status: "open" }, during.started, at)).toEqual({ kind: "unconfirmed" });
    const after = loads.begin();
    expect(resultAfterLoad({ kind: "unconfirmed" }, { status: "open" }, after.started, at)).toBeUndefined();
  });
});
