import { afterEach, describe, expect, it, vi } from "vitest";
import type { Claim, ClaimStore } from "./claims.js";
import { LONGEST_SIDE, PIXEL_LIMIT } from "./documents/clean-image.js";
import { SIZE_LIMIT } from "./documents/documents.js";
import type { ErrorAnswer } from "./errors.js";
import type { AuditRow, DocumentPosition, DocumentRecord, HistoryEntry, HistoryStore } from "./history.js";
import {
  csvCell,
  csvRow,
  documentChecks,
  documentRows,
  endRow,
  FILE_BATCH,
  fileTime,
  type HistoryFile,
  historyFileName,
  historyRows,
  headRows,
  prepareHistoryFile,
} from "./history-file.js";
import type { FindOrganisation, Membership } from "./organisations.js";
import type { Role } from "./roles.js";

/** When on, `can` refuses `claims.view` to every role. */
const refuseView = vi.hoisted(() => ({ on: false }));

vi.mock("./roles.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./roles.js")>();
  return {
    ...actual,
    can: (role: Role, permission: Parameters<typeof actual.can>[1]) => (refuseView.on && permission === "claims.view" ? false : actual.can(role, permission)),
  };
});

afterEach(() => {
  refuseView.on = false;
});

/** Jordan (manager, person 1) is in organisation 1, Riley (manager, person 2) in organisation 2. */
const MEMBERS: Record<string, Membership> = {
  "jordan@example.com": { id: 1, name: "Umbrella & Sons", role: "manager", personId: 1 },
  "riley@example.com": { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 },
  "avery@example.com": { id: 1, name: "Umbrella & Sons", role: "handler", personId: 3 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];

const CLAIM: Claim = {
  id: 4,
  policyNumber: "RD-00000004",
  product: "pet",
  holderName: "Edda Thunderby",
  description: "The dog ate an umbrella",
  status: "open",
  amountCents: 123_456,
  reportedOn: "2026-07-12",
  channel: "phone",
  decidedOn: null,
  decidedBy: null,
  decisionNote: null,
  filedBy: "Avery Made-up",
  filedById: 3,
  owner: "Morgan Made-up",
  ownerId: 4,
  assignedBy: null,
  assignedOn: null,
  incidentOn: null,
  incidentPlace: null,
  cause: null,
  detailsVersion: 1,
  coverLimitCents: null,
  deductibleCents: null,
  assignBy: null,
  decideBy: null,
  stage: "filed",
  openBlockingConditions: 0,
};

const NOW = new Date("2026-12-21T14:05:09.876Z");

/** A small reader of RFC 4180 text, for the tests: rows of cells. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\r" && text[index + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      index += 1;
    } else cell += character;
  }
  return rows;
}

const claimsWith = (): ClaimStore => ({
  list: vi.fn(async () => []),
  find: vi.fn(async (tenant: number, id: number) => (tenant === 1 && id === 4 ? CLAIM : undefined)),
  file: vi.fn(async () => undefined),
  decide: vi.fn(async () => undefined),
  owners: vi.fn(async () => []),
  findOwner: vi.fn(async () => undefined),
  take: vi.fn(async () => undefined),
  assign: vi.fn(async () => undefined),
  editDetails: vi.fn(async () => undefined),
  moveStage: vi.fn(async () => undefined),
});

const NAMES: Record<number, string> = { 1: "Jordan Made-up", 3: "Avery Made-up", 4: "Morgan Made-up" };

/** The moment of the document of this number, with microseconds: a hundred a day, all in the same millisecond. */
const momentOf = (index: number) => `2026-12-${String(1 + Math.floor(index / 100)).padStart(2, "0")}T10:00:00.000${String(index % 1000).padStart(3, "0")}Z`;

const documentOf = (index: number): DocumentRecord => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  fileName: `batch-${String(index).padStart(4, "0")}.pdf`,
  contentType: "application/pdf",
  sizeBytes: 900 + index,
  createdAt: momentOf(index),
  uploadedBy: "Avery Made-up",
});

/** Avery takes the claim, then Jordan unassigns Avery, by turns. */
const ownerRowOf = (index: number): AuditRow => ({
  id: String(index),
  action: "claim.owner_changed",
  actorType: "person",
  actorId: index % 2 === 1 ? 3 : 1,
  oldValues: { ownerId: index % 2 === 1 ? null : 3 },
  newValues: { ownerId: index % 2 === 1 ? 3 : null },
  occurredAt: new Date(Date.UTC(2026, 11, 21, 10, 0, 0) + index * 1_000),
});

/** A history store over these rows and documents, which reads forward by keyset as the statements do. */
function storeOf(rows: AuditRow[], documents: DocumentRecord[], names: Record<number, string> = NAMES) {
  const after = (record: DocumentRecord, position: DocumentPosition | null) =>
    position === null || record.createdAt > position.createdAt || (record.createdAt === position.createdAt && record.id > position.id);
  return {
    list: vi.fn(async () => []),
    listForward: vi.fn(async (_tenant: number, _claim: number, afterId: string | null, limit: number) =>
      rows.filter((row) => afterId === null || BigInt(row.id) > BigInt(afterId)).slice(0, limit),
    ),
    documents: vi.fn(async (_tenant: number, _claim: number, position: DocumentPosition | null, limit: number) =>
      documents.filter((record) => after(record, position)).slice(0, limit),
    ),
    names: vi.fn(async (_tenant: number, ids: number[]) => ids.flatMap((id) => (names[id] === undefined ? [] : [{ id, name: names[id] }]))),
  } satisfies HistoryStore;
}

const partsOf = (history = storeOf([], [])) => ({ find, claims: claimsWith(), history });

function isFile(value: HistoryFile | ErrorAnswer): value is HistoryFile {
  return "rest" in value;
}

async function prepared(history: ReturnType<typeof storeOf>, email = "jordan@example.com"): Promise<HistoryFile> {
  const file = await prepareHistoryFile(email, "1", "4", partsOf(history), { now: NOW });
  if (!isFile(file)) throw new Error("no file");
  return file;
}

async function chunksOf(file: HistoryFile): Promise<string[]> {
  const chunks: string[] = [];
  for await (const chunk of file.rest) chunks.push(chunk);
  return chunks;
}

describe("csvCell", () => {
  it("quotes plain text and doubles the quotes inside", () => {
    expect(csvCell("Made-up text")).toBe('"Made-up text"');
    expect(csvCell('A "made-up" quote')).toBe('"A ""made-up"" quote"');
    expect(csvCell("")).toBe('""');
  });

  it.each(["=", "+", "-", "@", "\t", "\r", "\n", "\uFF1D", "\uFF0B", "\uFF0D", "\uFF20"])("puts a tab before a cell starting with %j, also after spaces", (start) => {
    expect(csvCell(`${start}1+2`)).toBe(`"\t${start}1+2"`);
    expect(csvCell(`   ${start}1+2`)).toBe(`"\t   ${start}1+2"`);
  });

  it("leaves the same characters alone later in the text", () => {
    expect(csvCell("Made-up a=1+2 -3 @team")).toBe('"Made-up a=1+2 -3 @team"');
  });

  it("keeps a line break, a semicolon, accents and emoji inside the quotes", () => {
    expect(parseCsv(csvRow(["Zoë's roof;\nleaks ☔", "next"]))).toEqual([["Zoë's roof;\nleaks ☔", "next"]]);
  });

  it("keeps the OWASP example as one cell", () => {
    expect(parseCsv(csvRow(['=1+2";=1+2', "next"]))).toEqual([['\t=1+2";=1+2', "next"]]);
  });
});

describe("rows, times and names", () => {
  it("ends a row in CRLF", () => {
    expect(csvRow(["a", "b"])).toBe('"a","b"\r\n');
    expect(endRow()).toBe('"File","","","End of history",""\r\n');
  });

  it("gives times in UTC to the second, also from microseconds and other offsets", () => {
    expect(fileTime("2026-12-21T14:05:09.876Z")).toBe("2026-12-21 14:05:09");
    expect(fileTime("2026-12-21T14:05:09.123456Z")).toBe("2026-12-21 14:05:09");
    expect(fileTime("2026-12-21T23:30:00.000-05:00")).toBe("2026-12-22 04:30:00");
  });

  it("names the file by the claim and the day in UTC", () => {
    expect(historyFileName(42, new Date("2026-12-21T23:59:59.000-05:00"))).toBe("claim-42-history-2026-12-22.csv");
  });
});

describe("documentChecks", () => {
  const megabytes = `${SIZE_LIMIT / (1024 * 1024)} MB`;

  it("says what a PDF passed, and that its contents were not checked", () => {
    const text = documentChecks("application/pdf");
    expect(text).toBe(`one file of at most ${megabytes}; its first bytes match the PDF signature; kept as sent, its contents not checked.`);
  });

  it("says what an image passed, with the limits of the upload code", () => {
    const text = documentChecks("image/webp");
    for (const part of [
      `one file of at most ${megabytes}`,
      "its first bytes match a JPEG or PNG",
      "read without errors",
      `at most ${PIXEL_LIMIT / 1_000_000} megapixels and 8 bits per channel`,
      "turned upright",
      "all metadata removed",
      `at most ${LONGEST_SIDE.toLocaleString("en-US")} pixels on its longest side`,
      `kept as WebP of at most ${megabytes}.`,
    ]) {
      expect(text).toContain(part);
    }
    expect(text).toBe(
      "one file of at most 10 MB; its first bytes match a JPEG or PNG; read without errors; at most 16 megapixels and 8 bits per channel; turned upright; all metadata removed; at most 4,000 pixels on its longest side; kept as WebP of at most 10 MB.",
    );
  });
});

describe("headRows", () => {
  const labelsOf = (claim: Claim) =>
    parseCsv(headRows(claim, "Jordan Made-up", NOW))
      .filter(([section]) => section === "Claim")
      .map(([, , , label, value]) => [label, value]);

  it("starts with the byte order mark and the header, and ends with who made the file when", () => {
    const text = headRows(CLAIM, "Jordan Made-up", NOW);
    expect(text.startsWith('\uFEFF"Section","Time (UTC)","Person","Event","Detail"\r\n')).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows.slice(-2)).toEqual([
      ["File", "2026-12-21 14:05:09", "", "Made at", "2026-12-21 14:05:09"],
      ["File", "", "Jordan Made-up", "Downloaded by", "Jordan Made-up"],
    ]);
  });

  it("gives an undecided claim's summary, without a decision", () => {
    expect(labelsOf(CLAIM)).toEqual([
      ["Claim number", "4"],
      ["Policy number", "RD-00000004"],
      ["Product", "pet"],
      ["Policy holder", "Edda Thunderby"],
      ["Description", "The dog ate an umbrella"],
      ["Amount", "$1,234.56"],
      ["Reported on", "2026-07-12"],
      ["Channel", "phone"],
      ["Filed by", "Avery Made-up"],
      ["Owner", "Morgan Made-up"],
      ["Status", "Open"],
      ["Stage", "Filed"],
      ["Open blocking conditions", "0"],
    ]);
    expect(labelsOf({ ...CLAIM, status: "in review", stage: "in_review", openBlockingConditions: 2 }).slice(-3)).toEqual([
      ["Status", "In review"],
      ["Stage", "In review"],
      ["Open blocking conditions", "2"],
    ]);
    // A stage of a newer API still reads.
    expect(labelsOf({ ...CLAIM, stage: "on_hold" }).at(-2)).toEqual(["Stage", "On hold"]);
  });

  it("adds who decided, when and the note for a decided claim", () => {
    const decided: Claim = { ...CLAIM, status: "approved", stage: "paying", decidedBy: "Morgan Made-up", decidedOn: "2026-07-20", decisionNote: "Checked with the @fieldteam" };
    expect(labelsOf(decided).slice(-6)).toEqual([
      ["Status", "Approved"],
      ["Stage", "Paying"],
      ["Open blocking conditions", "0"],
      ["Decided by", "Morgan Made-up"],
      ["Decided on", "2026-07-20"],
      ["Decision note", "Checked with the @fieldteam"],
    ]);
  });

  it("says Unknown, Not recorded and Unassigned where the claim names nothing, and leaves out an empty note", () => {
    const rejected: Claim = { ...CLAIM, status: "rejected", stage: "closed", decidedBy: null, decidedOn: null, decisionNote: null, filedBy: null, owner: null };
    const labels = labelsOf(rejected);
    expect(labels).toContainEqual(["Filed by", "Unknown"]);
    expect(labels).toContainEqual(["Owner", "Unassigned"]);
    expect(labels.slice(-5)).toEqual([
      ["Status", "Rejected"],
      ["Stage", "Closed"],
      ["Open blocking conditions", "0"],
      ["Decided by", "Unknown"],
      ["Decided on", "Not recorded"],
    ]);
    expect(labelsOf({ ...rejected, decisionNote: "" }).map(([label]) => label)).not.toContain("Decision note");
  });

  it("guards a description that starts like a formula, and keeps its line break", () => {
    expect(labelsOf({ ...CLAIM, description: "=1+2 made-up\nsecond line" })).toContainEqual(["Description", "\t=1+2 made-up\nsecond line"]);
  });
});

describe("documentRows and historyRows", () => {
  it("gives each document with its uploader, size and checks, and Unknown without an uploader", () => {
    const rows = parseCsv(
      documentRows([
        { ...documentOf(1), fileName: "made-up-quote.pdf", sizeBytes: 84_000, createdAt: "2026-12-21T14:05:00.123456Z" },
        { ...documentOf(2), fileName: "made-up-roof.webp", contentType: "image/webp", sizeBytes: 2_500_000, uploadedBy: null },
      ]),
    );
    expect(rows[0]).toEqual([
      "Document",
      "2026-12-21 14:05:00",
      "Avery Made-up",
      "Document uploaded",
      `made-up-quote.pdf. PDF, 82 KB (84,000 bytes). Checks passed on upload: ${documentChecks("application/pdf")}`,
    ]);
    expect(rows[1]?.slice(2)).toEqual(["Unknown", "Document uploaded", `made-up-roof.webp. Image, 2.4 MB (2,500,000 bytes). Checks passed on upload: ${documentChecks("image/webp")}`]);
  });

  it("gives each change as its sentence, with who made it and the detail", () => {
    const entries: HistoryEntry[] = [
      { id: "1", action: "claim.filed", occurredAt: "2026-12-21T14:05:00.000Z", actor: { kind: "person", id: 3 }, before: null, after: { amountCents: 4_200, reportedOn: "2026-12-21", channel: "web" } },
      { id: "2", action: "claim.recorded", occurredAt: "2026-12-21T14:06:00.000Z", actor: { kind: "system" }, before: null, after: { status: "open", ownerId: null } },
      { id: "3", action: "claim.owner_changed", occurredAt: "2026-12-21T14:07:00.000Z", actor: { kind: "unknown" }, before: { ownerId: null }, after: { ownerId: 9 } },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 14:05:00", "Avery Made-up", "Avery Made-up filed the claim.", "$42.00, reported on 2026-12-21 through web."],
      ["History", "2026-12-21 14:06:00", "System", "System recorded the claim when its history began.", "Status open, owner Unassigned."],
      ["History", "2026-12-21 14:07:00", "Unknown", "Unknown assigned the claim to Unknown.", ""],
    ]);
  });

  it("gives a filing with only some incident facts, and a change of them, as their sentences", () => {
    const entries: HistoryEntry[] = [
      {
        id: "1",
        action: "claim.filed",
        occurredAt: "2026-12-21T14:05:00.000Z",
        actor: { kind: "person", id: 3 },
        before: null,
        after: { amountCents: 4_200, reportedOn: "2026-12-21", channel: "web", incidentOn: null, incidentPlace: "At home", cause: null },
      },
      {
        id: "2",
        action: "claim.details_changed",
        occurredAt: "2026-12-21T14:08:00.000Z",
        actor: { kind: "person", id: 3 },
        before: { incidentOn: null, cause: "storm" },
        after: { incidentOn: "2026-12-20", cause: "flood" },
      },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 14:05:00", "Avery Made-up", "Avery Made-up filed the claim.", "$42.00, reported on 2026-12-21 through web. Place: At home."],
      [
        "History",
        "2026-12-21 14:08:00",
        "Avery Made-up",
        "Avery Made-up changed the incident details.",
        "Date of the incident: not recorded to 2026-12-20. Cause: Storm, wind or hail to Flood.",
      ],
    ]);
  });
  it("gives a move of the stage, and the stage of the state when the history began, as their sentences", () => {
    const entries: HistoryEntry[] = [
      { id: "1", action: "claim.recorded", occurredAt: "2026-12-21T14:05:00.000Z", actor: { kind: "system" }, before: null, after: { status: "open", ownerId: null, stage: "filed" } },
      { id: "2", action: "claim.stage_changed", occurredAt: "2026-12-21T14:06:00.000Z", actor: { kind: "person", id: 3 }, before: { stage: "filed" }, after: { stage: "gathering_evidence" } },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 14:05:00", "System", "System recorded the claim when its history began.", "Status open, stage Filed, owner Unassigned."],
      ["History", "2026-12-21 14:06:00", "Avery Made-up", "Avery Made-up moved the claim to Gathering evidence.", "From Filed."],
    ]);
  });

  it("gives an add and a move of a condition as their sentences", () => {
    const entries: HistoryEntry[] = [
      {
        id: "1",
        action: "condition.added",
        occurredAt: "2026-12-21T14:05:00.000Z",
        actor: { kind: "person", id: 3 },
        before: null,
        after: { title: "Police report", reason: "Needed for a theft.", blocking: true, status: "open", ownerId: null, dueOn: null },
      },
      {
        id: "2",
        action: "condition.status_changed",
        occurredAt: "2026-12-21T14:06:00.000Z",
        actor: { kind: "person", id: 3 },
        before: { title: "Police report", status: "open", statusNote: null },
        after: { title: "Police report", status: "waived", statusNote: "Made-up note" },
      },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 14:05:00", "Avery Made-up", 'Avery Made-up added the condition "Police report".', "Blocking. Owner: Unassigned. Due: no due date. Reason: Needed for a theft."],
      ["History", "2026-12-21 14:06:00", "Avery Made-up", 'Avery Made-up waived the condition "Police report".', "Note: Made-up note"],
    ]);
  });

  it("gives a link of a document, the move it made and its removal as their sentences", () => {
    const link = { linkId: 5, title: "Police report", documentId: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", fileName: "made-up-quote.pdf" };
    const entries: HistoryEntry[] = [
      {
        id: "1",
        action: "condition.status_changed",
        occurredAt: "2026-12-21T14:05:00.000Z",
        actor: { kind: "person", id: 3 },
        before: { title: "Police report", status: "open", statusNote: null },
        after: { title: "Police report", status: "received", statusNote: "A document was linked." },
      },
      { id: "2", action: "condition.document_linked", occurredAt: "2026-12-21T14:05:00.000Z", actor: { kind: "person", id: 3 }, before: null, after: link },
      { id: "3", action: "condition.document_unlinked", occurredAt: "2026-12-21T14:06:00.000Z", actor: { kind: "person", id: 3 }, before: null, after: link },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 14:05:00", "Avery Made-up", 'Avery Made-up marked the condition "Police report" as received.', "Note: A document was linked."],
      ["History", "2026-12-21 14:05:00", "Avery Made-up", 'Avery Made-up linked the document "made-up-quote.pdf" to the condition "Police report".', ""],
      ["History", "2026-12-21 14:06:00", "Avery Made-up", 'Avery Made-up removed the document "made-up-quote.pdf" from the condition "Police report".', ""],
    ]);
  });
});

describe("the notes in the file", () => {
  it("give a note and a correction as their sentences, never their text", () => {
    const entries: HistoryEntry[] = [
      { id: "1", action: "note.added", occurredAt: "2026-12-21T15:00:00.000Z", actor: { kind: "person", id: 3 }, before: null, after: { correctsId: null } },
      { id: "2", action: "note.added", occurredAt: "2026-12-21T16:00:00.000Z", actor: { kind: "person", id: 4 }, before: null, after: { correctsId: 1 } },
    ];
    expect(parseCsv(historyRows(entries, (id) => NAMES[id] ?? "Unknown"))).toEqual([
      ["History", "2026-12-21 15:00:00", "Avery Made-up", "Avery Made-up added a note.", ""],
      ["History", "2026-12-21 16:00:00", "Morgan Made-up", "Morgan Made-up added a correction of an earlier note.", ""],
    ]);
  });
});

describe("prepareHistoryFile", () => {
  const readsOf = (parts: ReturnType<typeof partsOf>) =>
    [parts.claims.find, parts.history.list, parts.history.listForward, parts.history.documents, parts.history.names].map((method) => vi.mocked(method).mock.calls.length);

  it("checks the organisation first, and reads nothing for another one or one without the person", async () => {
    for (const [email, organisation, status] of [
      ["riley@example.com", "1", 404],
      ["jordan@example.com", "2", 404],
      ["jordan@example.com", "one", 404],
      ["nobody@example.com", "1", 403],
    ] as const) {
      const parts = partsOf();
      expect(await prepareHistoryFile(email, organisation, "4", parts, { now: NOW })).toMatchObject({ status });
      expect(readsOf(parts)).toEqual([0, 0, 0, 0, 0]);
    }
  });

  it("answers 404 for a claim id that is not one, and for a claim of no one's, reading no history", async () => {
    const parts = partsOf();
    expect(await prepareHistoryFile("jordan@example.com", "1", "four", parts, { now: NOW })).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(readsOf(parts)).toEqual([0, 0, 0, 0, 0]);
    expect(await prepareHistoryFile("jordan@example.com", "1", "5", parts, { now: NOW })).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
    expect(parts.claims.find).toHaveBeenCalledWith(1, 5);
    expect(readsOf(parts)).toEqual([1, 0, 0, 0, 0]);
  });

  it("answers 403 when the role may not view claims", async () => {
    const parts = partsOf();
    refuseView.on = true;
    expect(await prepareHistoryFile("jordan@example.com", "1", "4", parts, { now: NOW })).toMatchObject({ status: 403, body: { error: { code: "not_permitted" } } });
    expect(readsOf(parts)).toEqual([0, 0, 0, 0, 0]);
  });

  it("throws when a store fails before the first byte", async () => {
    const history = storeOf([], []);
    history.documents.mockRejectedValueOnce(new Error("made-up outage"));
    await expect(prepareHistoryFile("jordan@example.com", "1", "4", partsOf(history), { now: NOW })).rejects.toThrow("made-up outage");
  });

  it("gives the headers of a download and the start of the file, after reading only the first batch of documents", async () => {
    const history = storeOf([], [documentOf(1)]);
    const file = await prepared(history);
    expect(file.headers).toEqual({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="claim-4-history-2026-12-21.csv"; filename*=UTF-8''claim-4-history-2026-12-21.csv`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    });
    expect(file.head).toBe(headRows(CLAIM, "Jordan Made-up", NOW));
    expect(file.firstDocuments).toEqual([documentOf(1)]);
    expect(history.documents).toHaveBeenCalledExactlyOnceWith(1, 4, null, FILE_BATCH);
    expect(history.names).toHaveBeenCalledExactlyOnceWith(1, [1]);
    expect(history.listForward).not.toHaveBeenCalled();
  });
});

describe("the rest of the file", () => {
  const ROWS = Array.from({ length: 1_001 }, (_, index) => ownerRowOf(index + 1));
  const DOCUMENTS = Array.from({ length: 501 }, (_, index) => documentOf(index + 1));

  it("holds every document and every change once, in order, one batch per chunk, and ends with the last row", async () => {
    const history = storeOf(ROWS, DOCUMENTS);
    const file = await prepared(history);
    const chunks = await chunksOf(file);
    expect(chunks.at(-1)).toBe(endRow());
    for (const chunk of chunks) expect(parseCsv(chunk).length).toBeLessThanOrEqual(FILE_BATCH);
    const rows = chunks.flatMap(parseCsv);
    const documents = rows.filter(([section]) => section === "Document");
    expect(documents.map(([, , , , detail]) => detail?.split(".pdf.")[0])).toEqual(DOCUMENTS.map((record) => record.fileName.replace(".pdf", "")));
    const changes = rows.filter(([section]) => section === "History");
    expect(changes).toHaveLength(1_001);
    expect(changes.map(([, , , text]) => text)).toEqual(ROWS.map((_, index) => (index % 2 === 0 ? "Avery Made-up took the claim." : "Jordan Made-up unassigned Avery Made-up.")));
    expect(changes.map(([, time]) => time)).toEqual(ROWS.map((row) => fileTime(row.occurredAt.toISOString())));
    expect(rows.at(-1)).toEqual(["File", "", "", "End of history", ""]);
  });

  it("asks for each next batch after the last row written, with the moment as exact text", async () => {
    const history = storeOf(ROWS, DOCUMENTS);
    await chunksOf(await prepared(history));
    expect(history.listForward.mock.calls).toEqual([
      [1, 4, null, FILE_BATCH],
      [1, 4, "500", FILE_BATCH],
      [1, 4, "1000", FILE_BATCH],
    ]);
    expect(history.documents.mock.calls).toEqual([
      [1, 4, null, FILE_BATCH],
      [1, 4, { createdAt: DOCUMENTS[499]?.createdAt, id: DOCUMENTS[499]?.id }, FILE_BATCH],
    ]);
    expect(DOCUMENTS[499]?.createdAt).toMatch(/\.\d{6}Z$/);
  });

  it("reads the next batch only when the one before is asked for", async () => {
    const history = storeOf(ROWS, DOCUMENTS);
    const file = await prepared(history);
    await file.rest.next();
    expect(history.documents).toHaveBeenCalledTimes(1);
    await file.rest.next();
    expect(history.documents).toHaveBeenCalledTimes(2);
    expect(history.listForward).not.toHaveBeenCalled();
    await file.rest.return(undefined);
    expect(history.documents).toHaveBeenCalledTimes(2);
  });

  it("starts no query once the signal aborted, before or during the file", async () => {
    const stopped = new AbortController();
    stopped.abort();
    const before = partsOf(storeOf(ROWS, DOCUMENTS));
    await expect(prepareHistoryFile("jordan@example.com", "1", "4", before, { signal: stopped.signal, now: NOW })).rejects.toThrow();
    expect([before.claims.find, before.history.names, before.history.documents].map((method) => vi.mocked(method).mock.calls.length)).toEqual([0, 0, 0]);

    const history = storeOf(ROWS, DOCUMENTS);
    const stop = new AbortController();
    const file = await prepareHistoryFile("jordan@example.com", "1", "4", partsOf(history), { signal: stop.signal, now: NOW });
    if (!isFile(file)) throw new Error("no file");
    await file.rest.next();
    stop.abort();
    expect(await file.rest.next()).toEqual({ done: true, value: undefined });
    expect([history.documents.mock.calls.length, history.listForward.mock.calls.length]).toEqual([1, 0]);
  });

  it("gives only the last row for a claim without documents or changes", async () => {
    expect(await chunksOf(await prepared(storeOf([], [])))).toEqual([endRow()]);
  });

  it("names the downloader first, then per batch only the people not asked yet, each once", async () => {
    const history = storeOf(ROWS, []);
    const file = await prepared(history);
    await chunksOf(file);
    // Jordan, the downloader, is asked first; Avery in the first batch; nobody new after.
    expect(history.names.mock.calls).toEqual([
      [1, [1]],
      [1, [3]],
    ]);
  });

  it("names a downloader who appears nowhere in the history, and asks again for nobody whose name was not found", async () => {
    const rows = [ownerRowOf(1), { ...ownerRowOf(2), actorId: 9 }, ...Array.from({ length: 499 }, (_, index) => ownerRowOf(index + 3)), { ...ownerRowOf(502), actorId: 9 }];
    const history = storeOf(rows, []);
    const file = await prepared(history, "avery@example.com");
    expect(parseCsv(file.head.slice(1)).at(-1)).toEqual(["File", "", "Avery Made-up", "Downloaded by", "Avery Made-up"]);
    const text = (await chunksOf(file)).join("");
    expect(history.names.mock.calls).toEqual([
      [1, [3]],
      [1, [1, 9]],
    ]);
    expect(text).toContain("Unknown unassigned Avery Made-up.");
  });
});
