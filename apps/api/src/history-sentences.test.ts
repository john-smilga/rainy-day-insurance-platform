import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "./history.js";
import { actorName, causeLabel, describeEntry, fileSize, kindOf, money, stageLabel, UNKNOWN } from "./history-sentences.js";

// The same examples as the web app's history test, so the file and the panel say the same.
const PEOPLE = new Map([
  [1, "Jordan Made-up"],
  [3, "Avery Made-up"],
  [4, "Morgan Made-up"],
]);
const nameOf = (id: number) => PEOPLE.get(id) ?? UNKNOWN;

const entryOf = (fields: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: "12",
  action: "claim.owner_changed",
  occurredAt: "2026-12-21T14:05:00.000Z",
  actor: { kind: "person", id: 1 },
  before: { ownerId: null },
  after: { ownerId: 3 },
  ...fields,
});

const say = (fields: Partial<HistoryEntry>) => describeEntry(entryOf(fields), nameOf);

describe("describeEntry", () => {
  it("tells a filing, with its detail only when all of it is there", () => {
    const after = { amountCents: 123_456, reportedOn: "2026-12-01", channel: "web" };
    expect(say({ action: "claim.filed", actor: { kind: "person", id: 3 }, before: null, after })).toEqual({ text: "Avery Made-up filed the claim.", detail: "$1,234.56, reported on 2026-12-01 through web." });
    expect(say({ action: "claim.filed", before: null, after: { ...after, channel: 5 } })).toEqual({ text: "Jordan Made-up filed the claim." });
  });

  it("tells a decision, with the note when there is one", () => {
    expect(say({ action: "claim.decided", actor: { kind: "person", id: 4 }, after: { status: "approved", decisionNote: "Made-up quote checks out." } })).toEqual({
      text: "Morgan Made-up approved the claim.",
      detail: "Note: Made-up quote checks out.",
    });
    expect(say({ action: "claim.decided", after: { status: "rejected", decisionNote: null } })).toEqual({ text: "Jordan Made-up rejected the claim." });
    expect(say({ action: "claim.decided", after: { status: "in review", decisionNote: "" } })).toEqual({ text: "Jordan Made-up changed the decision." });
    expect(say({ action: "claim.decided", after: null })).toEqual({ text: "Jordan Made-up changed the decision." });
  });

  it("tells a take from an assignment, a reassignment and an unassignment", () => {
    expect(say({ actor: { kind: "person", id: 3 }, before: { ownerId: null }, after: { ownerId: 3 } }).text).toBe("Avery Made-up took the claim.");
    expect(say({ before: { ownerId: null }, after: { ownerId: 3 } }).text).toBe("Jordan Made-up assigned the claim to Avery Made-up.");
    expect(say({ before: { ownerId: 3 }, after: { ownerId: 4 } }).text).toBe("Jordan Made-up reassigned the claim from Avery Made-up to Morgan Made-up.");
    expect(say({ before: { ownerId: 4 }, after: { ownerId: null } }).text).toBe("Jordan Made-up unassigned Morgan Made-up.");
  });

  it("says only that the owner changed when a value is missing or wrong", () => {
    for (const [before, after] of [
      [null, { ownerId: 3 }],
      [{ ownerId: 3 }, {}],
      [{ ownerId: "3" }, { ownerId: 4 }],
      [{ ownerId: 0 }, { ownerId: 4 }],
      [{ ownerId: null }, { ownerId: null }],
    ]) {
      expect(say({ before, after }).text).toBe("Jordan Made-up changed the owner.");
    }
  });

  it("tells an upload, with a name only when there is one", () => {
    expect(say({ action: "document.uploaded", before: null, after: { fileName: "made-up-quote.pdf", contentType: "application/pdf", sizeBytes: 84_000 } })).toEqual({
      text: "Jordan Made-up uploaded made-up-quote.pdf.",
      detail: "PDF, 82 KB",
    });
    expect(say({ action: "document.uploaded", before: null, after: { contentType: "image/webp" } })).toEqual({ text: "Jordan Made-up uploaded a document." });
  });

  it("tells the state when the history began, by the system", () => {
    const system = { kind: "system" } as const;
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open", ownerId: 4 } })).toEqual({
      text: "System recorded the claim when its history began.",
      detail: "Status open, owner Morgan Made-up.",
    });
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "approved", ownerId: null } }).detail).toBe("Status approved, owner Unassigned.");
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open" } })).toEqual({ text: "System recorded the claim when its history began." });
    expect(say({ action: "document.recorded", actor: system, before: null, after: { fileName: "made-up-roof.webp" } })).toEqual({ text: "System recorded made-up-roof.webp when the history began." });
    expect(say({ action: "document.recorded", actor: system, before: null, after: {} }).text).toBe("System recorded a document when the history began.");
  });

  it("tells the incident facts of a filing after its detail, each only when it is there, in a fixed order", () => {
    const base = { amountCents: 123_456, reportedOn: "2026-12-01", channel: "web" };
    const filed = (facts: Record<string, unknown>) => say({ action: "claim.filed", actor: { kind: "person", id: 3 }, before: null, after: { ...base, ...facts } });
    const line = "$1,234.56, reported on 2026-12-01 through web.";
    expect(filed({ incidentOn: null, incidentPlace: null, cause: null })).toEqual({ text: "Avery Made-up filed the claim.", detail: line });
    expect(filed({ incidentOn: "2026-11-29" }).detail).toBe(`${line} Incident on 2026-11-29.`);
    expect(filed({ incidentPlace: "14 Puddle Lane, Drizzleton" }).detail).toBe(`${line} Place: 14 Puddle Lane, Drizzleton.`);
    expect(filed({ cause: "water_leak" }).detail).toBe(`${line} Cause: Water leak.`);
    expect(filed({ cause: "storm", incidentPlace: "At home", incidentOn: "2026-11-29" }).detail).toBe(
      `${line} Incident on 2026-11-29. Place: At home. Cause: Storm, wind or hail.`,
    );
  });

  it("tells a change of the incident details, one part for each fact that changed", () => {
    const changed = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
      say({ action: "claim.details_changed", actor: { kind: "person", id: 3 }, before, after });
    expect(changed({ incidentOn: "2026-11-28" }, { incidentOn: "2026-11-29" })).toEqual({
      text: "Avery Made-up changed the incident details.",
      detail: "Date of the incident: 2026-11-28 to 2026-11-29.",
    });
    expect(changed({ incidentPlace: "At home" }, { incidentPlace: "Rainport ferry terminal" }).detail).toBe("Place: At home to Rainport ferry terminal.");
    expect(changed({ cause: "storm" }, { cause: "flood" }).detail).toBe("Cause: Storm, wind or hail to Flood.");
    expect(changed({ cause: "flood", incidentOn: null, incidentPlace: "At home" }, { incidentPlace: "Garden hutch at home", cause: "fire", incidentOn: "2026-11-29" }).detail).toBe(
      "Date of the incident: not recorded to 2026-11-29. Place: At home to Garden hutch at home. Cause: Flood to Fire or smoke.",
    );
    expect(changed({ cause: null }, { cause: "lost_luggage" }).detail).toBe("Cause: not recorded to Lost or delayed luggage.");
    expect(changed({ cause: "storm" }, { cause: "hail_storm" }).detail).toBe("Cause: Storm, wind or hail to hail storm.");
    expect(changed({}, {})).toEqual({ text: "Avery Made-up changed the incident details." });
    expect(changed(null, null)).toEqual({ text: "Avery Made-up changed the incident details." });
  });

  it("words every cause, and one it does not know by its value", () => {
    expect(["storm", "fire", "theft", "collision", "accidental_damage", "illness_or_injury", "travel_disruption", "other"].map(causeLabel)).toEqual([
      "Storm, wind or hail",
      "Fire or smoke",
      "Theft or break-in",
      "Collision",
      "Accidental damage",
      "Illness or injury",
      "Travel disruption",
      "Something else",
    ]);
    expect(causeLabel("hail_storm")).toBe("hail storm");
  });

  it("tells a move of the stage, with the stage it came from", () => {
    const moved = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
      say({ action: "claim.stage_changed", actor: { kind: "person", id: 3 }, before, after });
    expect(moved({ stage: "filed" }, { stage: "gathering_evidence" })).toEqual({ text: "Avery Made-up moved the claim to Gathering evidence.", detail: "From Filed." });
    expect(moved({ stage: "in_review" }, { stage: "decided" })).toEqual({ text: "Avery Made-up moved the claim to Decided.", detail: "From In review." });
    expect(moved({ stage: "decided" }, { stage: "on_hold" })).toEqual({ text: "Avery Made-up moved the claim to On hold.", detail: "From Decided." });
    expect(moved({ stage: "filed" }, {})).toEqual({ text: "Avery Made-up changed the stage." });
    expect(moved(null, { stage: "closed" })).toEqual({ text: "Avery Made-up changed the stage." });
    expect(moved({ stage: 3 }, { stage: "closed" })).toEqual({ text: "Avery Made-up changed the stage." });
  });

  it("tells the stage of the state when the history began, when the row has one", () => {
    const system = { kind: "system" } as const;
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "approved", ownerId: 4, stage: "paying" } }).detail).toBe(
      "Status approved, stage Paying, owner Morgan Made-up.",
    );
    expect(say({ action: "claim.recorded", actor: system, before: null, after: { status: "open", ownerId: null } }).detail).toBe("Status open, owner Unassigned.");
  });

  it("words every stage, and one it does not know by its value with a capital", () => {
    expect(["filed", "gathering_evidence", "in_review", "decided", "paying", "closed"].map(stageLabel)).toEqual([
      "Filed",
      "Gathering evidence",
      "In review",
      "Decided",
      "Paying",
      "Closed",
    ]);
    expect(stageLabel("on_hold")).toBe("On hold");
  });

  it("tells an action it does not know only by who", () => {
    expect(say({ action: "claim.renamed", before: null, after: null })).toEqual({ text: "Jordan Made-up changed the claim." });
  });

  it("names an unknown author, and a person not named, as Unknown", () => {
    expect(say({ actor: { kind: "unknown" }, before: { ownerId: 3 }, after: { ownerId: 4 } }).text).toBe("Unknown reassigned the claim from Avery Made-up to Morgan Made-up.");
    expect(say({ actor: { kind: "person", id: 9 }, before: { ownerId: 8 }, after: { ownerId: 4 } }).text).toBe("Unknown reassigned the claim from Unknown to Morgan Made-up.");
    expect(actorName({ actor: { kind: "system" } }, nameOf)).toBe("System");
  });

  it("never shows a key or raw JSON", () => {
    const strange = { ownerId: { nested: "made-up" }, status: { kind: "x" }, decisionNote: ["x"], fileName: { name: "x" } };
    for (const action of ["claim.filed", "claim.decided", "claim.owner_changed", "document.uploaded", "claim.recorded", "document.recorded", "claim.details_changed", "claim.stage_changed", "made.up"]) {
      const { text, detail = "" } = say({ action, before: { ...strange, cause: { x: 1 }, stage: { x: 1 } }, after: { ...strange, incidentPlace: ["x"], stage: ["x"] } });
      expect(`${text} ${detail}`).not.toMatch(/[{}[\]"]|ownerId|fileName|decisionNote|incidentPlace|cause:/);
    }
  });
});

describe("the words of amounts and files, as the web app's", () => {
  it("gives dollars, sizes and kinds", () => {
    expect([money(123_456), money(5), money(100_000_000)]).toEqual(["$1,234.56", "$0.05", "$1,000,000.00"]);
    expect([fileSize(900), fileSize(84_000), fileSize(4_404_019)]).toEqual(["900 B", "82 KB", "4.2 MB"]);
    expect([kindOf("application/pdf"), kindOf("image/webp"), kindOf("text/plain")]).toEqual(["PDF", "Image", "File"]);
  });
});
