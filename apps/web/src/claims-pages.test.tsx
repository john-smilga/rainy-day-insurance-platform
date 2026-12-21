import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimKey, Navigation, OverviewArea } from "./App";
import { ClaimDetails, ClaimForm, ClaimListTools, ClaimTable, claimsGate, filingAccess, goToFiledClaim, HeldContent, holdThroughRecheck, readForm } from "./claims-pages";
import { type Claim, firstPage, type ListView, loadClaims, UNCONFIRMED_MESSAGE } from "./claims";
import { centsFromDollars } from "./money";
import { pageFor } from "./pages";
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
    const tools = renderToStaticMarkup(<ClaimListTools status={undefined} view={firstPage(outcome)} onStatus={() => undefined} />);
    expect(tools).not.toContain("File a claim");
    expect(filingAccess(outcome)).toEqual({ kind: "message", text: "Claims are not available yet." });
  });

  it("offers both once the list has answered", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], nextCursor: null })));
    const outcome = await loadClaims(PUDDLE.id, { limit: 1 }, new AbortController().signal);
    expect(renderToStaticMarkup(<ClaimListTools status={undefined} view={firstPage(outcome)} onStatus={() => undefined} />)).toContain("File a claim");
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
});

describe("the key of a latest claim", () => {
  const claim = { policyNumber: "RD-00000007", company: "Puddle Mutual", description: "Made up", status: "open", amountCents: 100, reportedOn: "2026-07-01" };

  it("is its id, and for an older API its policy and place, so two claims of one policy never share one", () => {
    expect(claimKey({ ...claim, id: 7 }, 0)).toBe("7");
    expect(claimKey(claim, 0)).not.toBe(claimKey(claim, 1));
  });
});
