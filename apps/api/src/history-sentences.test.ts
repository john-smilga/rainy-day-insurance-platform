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
    for (const action of ["claim.filed", "claim.decided", "claim.owner_changed", "document.uploaded", "claim.recorded", "document.recorded", "claim.details_changed", "claim.stage_changed", "condition.added", "condition.status_changed", "condition.details_changed", "condition.document_linked", "condition.document_unlinked", "note.added", "made.up"]) {
      const { text, detail = "" } = say({ action, before: { ...strange, cause: { x: 1 }, stage: { x: 1 } }, after: { ...strange, incidentPlace: ["x"], stage: ["x"] } });
      expect(`${text} ${detail}`).not.toMatch(/[{}[\]"]|ownerId|fileName|decisionNote|incidentPlace|cause:/);
    }
  });
});

describe("the sentences of conditions, as the web app's", () => {
  const added = { title: "Police report", reason: "Needed for a theft.", blocking: true, status: "open", ownerId: 4, dueOn: "2026-12-28" };

  it("tell an add, blocking and not, with and without an owner and a due date", () => {
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: added })).toEqual({
      text: 'Avery Made-up added the condition "Police report".',
      detail: "Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    });
    expect(say({ action: "condition.added", before: null, after: { ...added, blocking: false, ownerId: null, dueOn: null } })).toEqual({
      text: 'Jordan Made-up added the condition "Police report".',
      detail: "Not blocking. Owner: Unassigned. Due: no due date. Reason: Needed for a theft.",
    });
  });

  it("start the detail of an add from the library with its words, and not one typed by hand or from before the library", () => {
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: { ...added, templateId: 3 } })).toEqual({
      text: 'Avery Made-up added the condition "Police report".',
      detail: "From the library. Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    });
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: { ...added, templateId: null } }).detail).toBe(
      "Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.",
    );
    expect(say({ action: "condition.added", actor: { kind: "person", id: 3 }, before: null, after: added }).detail).toBe("Blocking. Owner: Morgan Made-up. Due: 2026-12-28. Reason: Needed for a theft.");
  });

  it("tell each move of the status, both kinds of reopening, and a waiver with its note", () => {
    const moved = (from: string, to: string, statusNote: string | null = null) =>
      say({ action: "condition.status_changed", actor: { kind: "person", id: 4 }, before: { title: "Police report", status: from, statusNote: null }, after: { title: "Police report", status: to, statusNote } });
    expect(moved("open", "received")).toEqual({ text: 'Morgan Made-up marked the condition "Police report" as received.' });
    expect(moved("received", "cleared")).toEqual({ text: 'Morgan Made-up cleared the condition "Police report".' });
    expect(moved("received", "open")).toEqual({ text: 'Morgan Made-up sent the condition "Police report" back to open.' });
    expect(moved("cleared", "open")).toEqual({ text: 'Morgan Made-up reopened the condition "Police report".' });
    expect(moved("waived", "open")).toEqual({ text: 'Morgan Made-up reopened the condition "Police report".' });
    expect(moved("open", "waived", "Made-up photos are enough.")).toEqual({ text: 'Morgan Made-up waived the condition "Police report".', detail: "Note: Made-up photos are enough." });
    expect(moved("open", "on_hold")).toEqual({ text: 'Morgan Made-up changed the condition "Police report".' });
  });

  it("tell a change of the owner and the due date, each only when it changed", () => {
    const changed = (before: Record<string, unknown>, after: Record<string, unknown>) =>
      say({ action: "condition.details_changed", actor: { kind: "person", id: 3 }, before: { title: "Police report", ...before }, after: { title: "Police report", ...after } });
    expect(changed({ ownerId: null, dueOn: "2026-12-28" }, { ownerId: 4, dueOn: null })).toEqual({
      text: 'Avery Made-up changed the condition "Police report".',
      detail: "Owner: Unassigned to Morgan Made-up. Due: 2026-12-28 to no due date.",
    });
    expect(changed({ dueOn: null }, { dueOn: "2027-01-04" })).toEqual({ text: 'Avery Made-up changed the condition "Police report".', detail: "Due: no due date to 2027-01-04." });
    expect(changed({}, {})).toEqual({ text: 'Avery Made-up changed the condition "Police report".' });
  });

  it("tell a link of a document and its removal, naming the file and the condition", () => {
    const link = { linkId: 5, title: "Police report", documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf" };
    expect(say({ action: "condition.document_linked", actor: { kind: "person", id: 3 }, before: null, after: link })).toEqual({
      text: 'Avery Made-up linked the document "made-up-quote.pdf" to the condition "Police report".',
    });
    expect(say({ action: "condition.document_unlinked", actor: { kind: "person", id: 3 }, before: null, after: link })).toEqual({
      text: 'Avery Made-up removed the document "made-up-quote.pdf" from the condition "Police report".',
    });
  });

  it("say a document and a condition when the file name or the title is missing", () => {
    expect(say({ action: "condition.document_linked", before: null, after: { linkId: 5, title: "Police report" } }).text).toBe(
      'Jordan Made-up linked a document to the condition "Police report".',
    );
    expect(say({ action: "condition.document_unlinked", before: null, after: { linkId: 5, fileName: "made-up-quote.pdf" } }).text).toBe(
      'Jordan Made-up removed the document "made-up-quote.pdf" from a condition.',
    );
    expect(say({ action: "condition.document_linked", before: null, after: null }).text).toBe("Jordan Made-up linked a document to a condition.");
  });

  it("say a condition when the title is missing", () => {
    expect(say({ action: "condition.added", before: null, after: { blocking: true } }).text).toBe("Jordan Made-up added a condition.");
    expect(say({ action: "condition.status_changed", before: null, after: { status: "cleared" } }).text).toBe("Jordan Made-up cleared a condition.");
    expect(say({ action: "condition.details_changed", before: null, after: null }).text).toBe("Jordan Made-up changed a condition.");
  });
});

describe("the sentences of notes, as the web app's", () => {
  it("tell a note and a correction, never with a detail", () => {
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: null } })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 4 }, before: null, after: { correctsId: 11 } })).toEqual({ text: "Morgan Made-up added a correction of an earlier note." });
  });

  it("say a note when the note it corrects is missing or not a whole number", () => {
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: {} })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: null })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: "11" } })).toEqual({ text: "Avery Made-up added a note." });
    expect(say({ action: "note.added", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: 1.5 } })).toEqual({ text: "Avery Made-up added a note." });
  });
});

describe("the words of amounts and files, as the web app's", () => {
  it("gives dollars, sizes and kinds", () => {
    expect([money(123_456), money(5), money(100_000_000)]).toEqual(["$1,234.56", "$0.05", "$1,000,000.00"]);
    expect([fileSize(900), fileSize(84_000), fileSize(4_404_019)]).toEqual(["900 B", "82 KB", "4.2 MB"]);
    expect([kindOf("application/pdf"), kindOf("image/webp"), kindOf("text/plain")]).toEqual(["PDF", "Image", "File"]);
  });
});
