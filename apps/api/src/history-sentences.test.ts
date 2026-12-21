import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "./history.js";
import { actorName, describeEntry, fileSize, kindOf, money, UNKNOWN } from "./history-sentences.js";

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
    for (const action of ["claim.filed", "claim.decided", "claim.owner_changed", "document.uploaded", "claim.recorded", "document.recorded", "made.up"]) {
      const { text, detail = "" } = say({ action, before: strange, after: strange });
      expect(`${text} ${detail}`).not.toMatch(/[{}[\]"]|ownerId|fileName|decisionNote/);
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
