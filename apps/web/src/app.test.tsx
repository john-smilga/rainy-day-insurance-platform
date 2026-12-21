import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OverviewArea } from "./App";
import { createOverviewView, type Overview, type OverviewSource, type OverviewView } from "./overview";
import type { Session } from "./session";

const DRIZZLE = { id: 1, name: "Drizzle Direct" };
const PUDDLE = { id: 2, name: "Puddle Mutual" };
const overviewOf = (name: string): Overview => ({
  companies: [{ name, policies: 3, claims: 1, claimedCents: 12_300 }],
  latestClaims: [{ policyNumber: `RD-${name.length}`, company: name, description: "Made up", status: "open", amountCents: 12_300, reportedOn: "2026-07-01" }],
});

/** The start page as App draws it: the overview of the session of this moment, and nothing that belongs to another. */
function startPage() {
  const pending = new Map<number | "public", (overview: Overview | undefined) => void>();
  const load = vi.fn(
    (_signal: AbortSignal, source: OverviewSource) =>
      new Promise<Overview | undefined>((resolve) => {
        pending.set(source.kind === "organisation" ? source.id : "public", resolve);
      }),
  );
  let session: Session | "loading" = "loading";
  let shown: { session: Session | "loading"; view: OverviewView } | undefined;
  /** Every view handed over, so a late answer that was let through shows up here even if the page hides it. */
  const views: OverviewView[] = [];
  const overviews = createOverviewView(load, (forSession, view) => {
    shown = { session: forSession, view };
    views.push(view);
  });
  return {
    load,
    views,
    answer: (key: number | "public", overview: Overview | undefined) => pending.get(key)?.(overview),
    switchTo(next: Session | "loading") {
      session = next;
      overviews.sessionChanged(next);
    },
    html: () => renderToStaticMarkup(<OverviewArea view={shown?.session === session ? shown.view : { kind: "loading" }} />),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the start page", () => {
  it("hides the first organisation during the session check, never shows its late answer, and shows the second", async () => {
    const page = startPage();
    page.switchTo({ kind: "signed-in", name: "Jordan Example", organisation: DRIZZLE });
    expect(page.html()).toContain("Loading…");

    page.switchTo("loading");
    page.answer(DRIZZLE.id, overviewOf(DRIZZLE.name));
    await settle();
    expect(page.html()).toContain("Loading…");
    expect(page.html()).not.toContain(DRIZZLE.name);

    page.switchTo({ kind: "signed-in", name: "Riley Example", organisation: PUDDLE });
    page.answer(DRIZZLE.id, overviewOf(DRIZZLE.name));
    await settle();
    expect(page.html()).not.toContain(DRIZZLE.name);

    page.answer(PUDDLE.id, overviewOf(PUDDLE.name));
    await settle();
    expect(page.html()).toContain(PUDDLE.name);
    expect(page.html()).not.toContain(DRIZZLE.name);
    expect(page.views.filter((view) => view.kind === "shown").map((view) => view.overview.companies[0]?.name)).toEqual([PUDDLE.name]);
    expect(page.load.mock.calls.map(([, source]) => source)).toEqual([
      { kind: "organisation", ...DRIZZLE },
      { kind: "organisation", ...PUDDLE },
    ]);
  });

  it("hides what was shown as soon as the session is asked again", async () => {
    const page = startPage();
    page.switchTo({ kind: "signed-in", name: "Jordan Example", organisation: DRIZZLE });
    page.answer(DRIZZLE.id, overviewOf(DRIZZLE.name));
    await settle();
    expect(page.html()).toContain(DRIZZLE.name);
    page.switchTo("loading");
    expect(page.html()).not.toContain(DRIZZLE.name);
  });

  it.each([
    [null, "Your account has no organisation yet."],
    ["unavailable", "Your organisation&#x27;s data cannot be loaded right now."],
  ] as const)("shows a message and never the public overview for the organisation %j", async (organisation, message) => {
    const page = startPage();
    page.switchTo({ kind: "signed-in", name: "Riley Example", organisation });
    await settle();
    expect(page.html()).toContain(message);
    expect(page.load).not.toHaveBeenCalled();
  });

  it("shows the public overview to someone who is signed out", async () => {
    const page = startPage();
    page.switchTo({ kind: "signed-out" });
    page.answer("public", overviewOf(PUDDLE.name));
    await settle();
    expect(page.html()).toContain(PUDDLE.name);
  });

  it("shows everyone only the companies and their policies, and the organisation everything", async () => {
    const page = startPage();
    page.switchTo({ kind: "signed-out" });
    page.answer("public", overviewOf(PUDDLE.name));
    await settle();
    const everyone = page.html();
    expect(everyone).toContain(PUDDLE.name);
    expect(everyone).toContain("Policies");
    for (const text of ["Claims", "Claimed", "$123.00", "Latest claims", "Made up"]) expect(everyone).not.toContain(text);

    page.switchTo({ kind: "signed-in", name: "Riley Example", organisation: PUDDLE });
    page.answer(PUDDLE.id, overviewOf(PUDDLE.name));
    await settle();
    for (const text of ["Claims", "Claimed", "$123.00", "Latest claims", "Made up"]) expect(page.html()).toContain(text);
  });

  it("says when the data cannot be loaded", async () => {
    const page = startPage();
    page.switchTo({ kind: "signed-out" });
    page.answer("public", undefined);
    await settle();
    expect(page.html()).toContain("The data cannot be loaded.");
  });
});
