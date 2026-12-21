import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DETAILS_CHANGED, DETAILS_DECIDED, detailsMessage, type DetailsResult, detailsResultAfterLoad, NOT_RECORDED, NOT_SET } from "./claim-file";
import { ClaimFacts, DetailsArea, type DetailsAreaProps, DetailsSection, IncidentFields } from "./claim-file-sections";
import type { Claim } from "./claims";
import { RELOADING_CLAIM } from "./owner-section";

const TODAY = "2026-12-21";

/** A claim of an API from before the incident details. */
const OLDER: Claim = {
  id: 7,
  policyNumber: "RD-00000007",
  product: "home",
  holderName: "Ada Rainwater",
  description: "Water came through the roof",
  status: "open",
  amountCents: 125_050,
  reportedOn: "2026-12-10",
  channel: "web",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: "Avery Made-up",
  filedById: 3,
  owner: null,
  ownerId: null,
  assignedBy: null,
  assignedOn: null,
};

const CLAIM: Claim = {
  ...OLDER,
  incidentOn: "2026-12-08",
  incidentPlace: "14 Puddle Lane, Drizzleton",
  cause: "storm",
  detailsVersion: 2,
  coverLimitCents: 25_000_000,
  deductibleCents: 100_000,
  assignBy: "2026-12-12",
  decideBy: "2026-12-31",
};

/** The term and the details of each row, in order. */
const rowsOf = (html: string) => [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map(([, term, details]) => [term, details?.replace(/<[^>]+>/g, "")]);

describe("ClaimFacts", () => {
  it("draws the incident, the policy with its cover, and the handling, each under its title", () => {
    const html = renderToStaticMarkup(<ClaimFacts claim={CLAIM} today={TODAY} />);
    const titles = [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map(([, title]) => title);
    expect(titles).toEqual(["Incident", "Policy and cover", "Handling"]);
    expect(rowsOf(html)).toEqual([
      ["What happened", "Water came through the roof"],
      ["Date of the incident", "2026-12-08"],
      ["Where", "14 Puddle Lane, Drizzleton"],
      ["Cause", "Storm, wind or hail"],
      ["Amount claimed", "$1,250.50"],
      ["Reported", "2026-12-10"],
      ["Reported through", "web"],
      ["Policy", "RD-00000007"],
      ["Product", "home"],
      ["Holder", "Ada Rainwater"],
      ["Cover limit", "$250,000.00"],
      ["Deductible", "$1,000.00"],
      ["Status", "open"],
      ["Filed by", "Avery Made-up"],
      ["Owner", "Unassigned"],
      ["Assign by", "2026-12-12, overdue"],
      ["Decide by", "2026-12-31"],
      ["Decided", "Not yet"],
    ]);
  });

  it("draws the stage after the status in words, and leaves it out for an older API", () => {
    const rows = rowsOf(renderToStaticMarkup(<ClaimFacts claim={{ ...CLAIM, stage: "gathering_evidence" }} today={TODAY} />));
    const terms = rows.map(([term]) => term);
    expect(terms.indexOf("Stage")).toBe(terms.indexOf("Status") + 1);
    expect(rows).toContainEqual(["Stage", "Gathering evidence"]);
    expect(rowsOf(renderToStaticMarkup(<ClaimFacts claim={{ ...CLAIM, stage: "on_hold" }} today={TODAY} />))).toContainEqual(["Stage", "On hold"]);
    expect(rowsOf(renderToStaticMarkup(<ClaimFacts claim={CLAIM} today={TODAY} />)).map(([term]) => term)).not.toContain("Stage");
  });

  it("draws none of the new rows for a claim of an older API", () => {
    const terms = rowsOf(renderToStaticMarkup(<ClaimFacts claim={OLDER} today={TODAY} />)).map(([term]) => term);
    for (const term of ["Date of the incident", "Where", "Cause", "Cover limit", "Deductible", "Assign by", "Decide by"]) expect(terms).not.toContain(term);
    expect(terms).toContain("Amount claimed");
  });

  it("says Not recorded for empty facts and cover, and Not set for empty deadlines", () => {
    const empty = { ...CLAIM, incidentOn: null, incidentPlace: null, cause: null, coverLimitCents: null, deductibleCents: null, assignBy: null, decideBy: null };
    const rows = new Map(rowsOf(renderToStaticMarkup(<ClaimFacts claim={empty} today={TODAY} />)).map(([term, details]) => [term, details]));
    for (const term of ["Date of the incident", "Where", "Cause", "Cover limit", "Deductible"]) expect(rows.get(term)).toBe(NOT_RECORDED);
    for (const term of ["Assign by", "Decide by"]) expect(rows.get(term)).toBe(NOT_SET);
  });

  it("marks a deadline done once the claim has an owner, or a decision, and a cause it does not know by its value", () => {
    const owned = { ...CLAIM, ownerId: 3, owner: "Avery Made-up", cause: "hail_storm" };
    const rows = new Map(rowsOf(renderToStaticMarkup(<ClaimFacts claim={owned} today={TODAY} />)).map(([term, details]) => [term, details]));
    expect([rows.get("Assign by"), rows.get("Cause")]).toEqual(["2026-12-12, done", "hail storm"]);
    const decided = { ...CLAIM, status: "approved", decidedOn: "2026-12-20", decidedBy: "Morgan Made-up", decideBy: "2026-12-15" };
    const decidedRows = new Map(rowsOf(renderToStaticMarkup(<ClaimFacts claim={decided} today={TODAY} />)).map(([term, details]) => [term, details]));
    expect([decidedRows.get("Decide by"), decidedRows.get("Decided by")]).toEqual(["2026-12-15, done", "Morgan Made-up"]);
  });
});

describe("IncidentFields", () => {
  it("asks for the day up to today, the place without a maximum, and a cause from the list", () => {
    const html = renderToStaticMarkup(<IncidentFields errors={{ incidentPlace: "Made-up error." }} today={TODAY} required />);
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    const day = inputs.find((input) => input.includes('name="incidentOn"')) ?? "";
    expect([day.includes('type="date"'), day.includes('max="2026-12-21"')]).toEqual([true, true]);
    expect(inputs.some((input) => input.includes('name="incidentPlace"'))).toBe(true);
    expect(html).not.toContain("maxLength");
    expect(html).not.toContain("maxlength");
    expect(html).toContain("Choose a cause");
    expect(html).toContain('<option value="lost_luggage">Lost or delayed luggage</option>');
    expect(html).toContain("Made-up error.");
  });
});

const area = (props: Partial<DetailsAreaProps> = {}) =>
  renderToStaticMarkup(
    <DetailsArea
      message={undefined}
      editable
      draft={undefined}
      errors={{}}
      today={TODAY}
      sending={false}
      busy={false}
      onEdit={() => undefined}
      onDraft={() => undefined}
      onSave={() => undefined}
      onCancel={() => undefined}
      {...props}
    />,
  );

describe("DetailsArea", () => {
  it("offers Edit when it may, and nothing at all when it may not and there is nothing to say", () => {
    expect(area()).toContain(">Edit<");
    expect(area({ editable: false })).toBe("");
  });

  it("still shows its message when nothing can be edited any more, as after a decision", () => {
    const html = area({ editable: false, message: DETAILS_DECIDED });
    expect(html).toContain(DETAILS_DECIDED);
    expect(html).not.toContain(">Edit<");
  });

  it("draws the form with the draft, the errors and the state of the save", () => {
    const draft = { version: 2, incidentOn: "2026-12-08", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm" };
    const html = area({ draft, errors: { cause: "A recorded cause cannot be removed; correct it instead.", form: "Nothing has changed." } });
    expect(html).toContain('value="14 Puddle Lane, Drizzleton"');
    expect(html).toContain('value="2026-12-08"');
    expect(html).toContain("A recorded cause cannot be removed; correct it instead.");
    expect(html).toContain("Nothing has changed.");
    expect(html).toContain(">Save<");
    expect(html).not.toContain(">Edit<");
    const sending = area({ draft, sending: true, busy: true });
    expect(sending).toContain("Saving…");
    expect(sending).not.toContain("Cancel");
  });

  it("disables the three incident inputs while the save is on its way, and only then", () => {
    const draft = { version: 2, incidentOn: "2026-12-08", incidentPlace: "14 Puddle Lane, Drizzleton", cause: "storm" };
    const controls = (html: string) => html.match(/<(input|select)[^>]*>/g) ?? [];
    const sending = controls(area({ draft, sending: true, busy: true }));
    expect(sending).toHaveLength(3);
    expect(sending.every((control) => / disabled=""/.test(control))).toBe(true);
    const idle = controls(area({ draft }));
    expect(idle).toHaveLength(3);
    expect(idle.some((control) => / disabled=""/.test(control))).toBe(false);
  });

  it("keeps a cause written by a newer API as a choice", () => {
    expect(area({ draft: { version: 2, incidentOn: "", incidentPlace: "", cause: "hail_storm" } })).toContain('<option value="hail_storm" selected="">hail storm</option>');
  });
});

describe("DetailsSection", () => {
  const section = (claim: Claim, canEdit: boolean) =>
    renderToStaticMarkup(
      <DetailsSection
        organisationId={1}
        claim={claim}
        loadedAt={0}
        canEdit={canEdit}
        busy={false}
        onBusy={() => undefined}
        onAttempt={() => 1}
        onAnswered={() => ({ at: 2, current: true })}
        onChanged={() => undefined}
        onReload={() => undefined}
        now={() => new Date(`${TODAY}T10:00:00Z`)}
      />,
    );

  it("hides the button without the permission, without a version, and for a decided claim", () => {
    expect(section(CLAIM, true)).toContain(">Edit<");
    expect(section(CLAIM, false)).toBe("");
    expect(section(OLDER, true)).toBe("");
    expect(section({ ...CLAIM, status: "rejected" }, true)).toBe("");
  });
});

describe("after an edit that met someone else's change", () => {
  it.each([
    [{ kind: "details-changed" } as DetailsResult, DETAILS_CHANGED],
    [{ kind: "already-decided" } as DetailsResult, DETAILS_DECIDED],
  ])("says the claim is loading, then what happened once a fresh claim arrived: %j", (result, settled) => {
    // While the claim loads again, the page holds `reloading`; the message is the page's own.
    const waiting = area({ message: detailsMessage(result, false) });
    expect(waiting).toContain(RELOADING_CLAIM);
    expect(waiting).not.toContain(settled);
    // A fresh claim arrived: the result stays through the load, and the message says what happened.
    const kept = detailsResultAfterLoad(result, 5, 3);
    expect(area({ message: detailsMessage(kept, true), editable: result.kind === "details-changed" })).toContain(settled);
  });

  it("never says the newest values are shown when the reload failed: the sections start afresh with the claim", () => {
    // A failed load takes the sections away; when they come back, their state is new and holds no result.
    expect(renderToStaticMarkup(<DetailsSection organisationId={1} claim={CLAIM} loadedAt={9} canEdit busy={false} onBusy={() => undefined} onAttempt={() => 1} onAnswered={() => ({ at: 2, current: true })} onChanged={() => undefined} onReload={() => undefined} reloading={undefined} />)).not.toContain(DETAILS_CHANGED);
  });
});
