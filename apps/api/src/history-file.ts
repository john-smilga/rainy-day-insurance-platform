// The whole history of one claim as one CSV file. Only the allowlisted fields of `HISTORY_FIELDS` and people's names come
// from the audit log, never an email or an id of a person. Every read names the organisation and the claim. The file is
// read and written in batches, so its size never limits the memory.

import type { Claim, ClaimStatus, ClaimStore } from "./claims.js";
import { PIXEL_LIMIT, LONGEST_SIDE } from "./documents/clean-image.js";
import { contentDisposition, SIZE_LIMIT, type StoredType } from "./documents/documents.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { type DocumentRecord, type HistoryEntry, type HistoryStore, personIdsOf, toEntries } from "./history.js";
import { actorName, describeEntry, fileSize, kindOf, money, stageLabel, UNKNOWN } from "./history-sentences.js";
import { checkOrganisation, type FindOrganisation, readId } from "./organisations.js";

/** How many rows are read, and written, at a time. */
export const FILE_BATCH = 500;

/** The longest a whole file may take, under the load balancer's idle limit of 60 seconds. */
export const HISTORY_FILE_TIME_LIMIT_MS = 50_000;

/** The first characters a spreadsheet may read as the start of a formula, also in their full-width forms. */
const FORMULA_START = /^ *[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/u;

/**
 * One cell, as OWASP describes against formulas in CSV files: always quoted with its quotes doubled, so typed text can
 * never start a new cell, and with a tab in front when it starts like a formula, which a spreadsheet then shows as text.
 */
export function csvCell(text: string): string {
  const guarded = FORMULA_START.test(text) ? `\t${text}` : text;
  return `"${guarded.replaceAll('"', '""')}"`;
}

/** One row, ending in CRLF as RFC 4180 has it. */
export const csvRow = (cells: readonly string[]): string => `${cells.map(csvCell).join(",")}\r\n`;

/** A moment as "YYYY-MM-DD HH:MM:SS" in UTC, which spreadsheets read as a date and time. */
export const fileTime = (isoText: string): string => new Date(isoText).toISOString().slice(0, 19).replace("T", " ");

/** The name of the file: digits, letters and dashes only, made here, never from the request. */
export const historyFileName = (claimId: number, now: Date): string => `claim-${claimId}-history-${now.toISOString().slice(0, 10)}.csv`;

const MEGABYTES = `${SIZE_LIMIT / (1024 * 1024)} MB`;
const grouped = new Intl.NumberFormat("en-US");

/** The checks every stored file of this type passed on upload: a file that fails one is never stored. */
export function documentChecks(contentType: StoredType): string {
  if (contentType === "application/pdf") return `one file of at most ${MEGABYTES}; its first bytes match the PDF signature; kept as sent, its contents not checked.`;
  return [
    `one file of at most ${MEGABYTES}`,
    "its first bytes match a JPEG or PNG",
    "read without errors",
    `at most ${PIXEL_LIMIT / 1_000_000} megapixels and 8 bits per channel`,
    "turned upright",
    "all metadata removed",
    `at most ${grouped.format(LONGEST_SIDE)} pixels on its longest side`,
    `kept as WebP of at most ${MEGABYTES}.`,
  ].join("; ");
}

const HEADER = ["Section", "Time (UTC)", "Person", "Event", "Detail"];

/** Makes spreadsheets read accents and emoji right. */
const BYTE_ORDER_MARK = "\uFEFF";

const STATUS_LABELS: Record<ClaimStatus, string> = { open: "Open", "in review": "In review", approved: "Approved", rejected: "Rejected" };

const claimRow = (label: string, value: string) => csvRow(["Claim", "", "", label, value]);

/** The start of the file: its header, the claim's summary and who made the file when. */
export function headRows(claim: Claim, downloadedBy: string, now: Date): string {
  const rows = [
    claimRow("Claim number", String(claim.id)),
    claimRow("Policy number", claim.policyNumber),
    claimRow("Product", claim.product),
    claimRow("Policy holder", claim.holderName),
    claimRow("Description", claim.description),
    claimRow("Amount", money(claim.amountCents)),
    claimRow("Reported on", claim.reportedOn),
    claimRow("Channel", claim.channel),
    claimRow("Filed by", claim.filedBy ?? UNKNOWN),
    claimRow("Owner", claim.owner ?? "Unassigned"),
    claimRow("Status", STATUS_LABELS[claim.status]),
    claimRow("Stage", stageLabel(claim.stage)),
    claimRow("Open blocking conditions", String(claim.openBlockingConditions)),
  ];
  if (claim.status === "approved" || claim.status === "rejected") {
    rows.push(claimRow("Decided by", claim.decidedBy ?? UNKNOWN), claimRow("Decided on", claim.decidedOn ?? "Not recorded"));
    if (claim.decisionNote !== null && claim.decisionNote !== "") rows.push(claimRow("Decision note", claim.decisionNote));
  }
  const madeAt = fileTime(now.toISOString());
  rows.push(csvRow(["File", madeAt, "", "Made at", madeAt]), csvRow(["File", "", downloadedBy, "Downloaded by", downloadedBy]));
  return `${BYTE_ORDER_MARK}${csvRow(HEADER)}${rows.join("")}`;
}

/** The documents, each with who uploaded it and the checks it passed. */
export const documentRows = (records: readonly DocumentRecord[]): string =>
  records
    .map(({ fileName, contentType, sizeBytes, createdAt, uploadedBy }) =>
      csvRow([
        "Document",
        fileTime(createdAt),
        uploadedBy ?? UNKNOWN,
        "Document uploaded",
        `${fileName}. ${kindOf(contentType)}, ${fileSize(sizeBytes)} (${grouped.format(sizeBytes)} bytes). Checks passed on upload: ${documentChecks(contentType)}`,
      ]),
    )
    .join("");

/** The changes, each as the sentence of the history panel, with who made it. */
export const historyRows = (entries: readonly HistoryEntry[], name: (id: number) => string): string =>
  entries
    .map((entry) => {
      const { text, detail } = describeEntry(entry, name);
      return csvRow(["History", fileTime(entry.occurredAt), actorName(entry, name), text, detail ?? ""]);
    })
    .join("");

/** The last row of every whole file. A file without it was cut off on the way. */
export const endRow = (): string => csvRow(["File", "", "", "End of history", ""]);

export type HistoryFileParts = { find: FindOrganisation; claims: ClaimStore; history: HistoryStore };

/** A file ready to send: its headers, its start, and the rest, one batch at a time. */
export type HistoryFile = {
  headers: Record<string, string>;
  head: string;
  firstDocuments: DocumentRecord[];
  rest: AsyncGenerator<string, void, undefined>;
};

/**
 * The rest of the file after its start: the documents, oldest first, then the changes, oldest first, then the last row.
 * Each chunk is one batch. Names are asked for only once per person, and only for the people of a batch not yet asked.
 */
async function* restOf(
  organisationId: number,
  claimId: number,
  history: HistoryStore,
  firstDocuments: DocumentRecord[],
  names: Map<number, string>,
  asked: Set<number>,
  signal: AbortSignal | undefined,
) {
  // Once the download is stopped, no further query starts, and the file ends without its last row.
  const stopped = () => signal?.aborted === true;
  let documents = firstDocuments;
  for (;;) {
    if (documents.length > 0) yield documentRows(documents);
    const last = documents.at(-1);
    if (documents.length < FILE_BATCH || last === undefined) break;
    if (stopped()) return;
    documents = await history.documents(organisationId, claimId, { createdAt: last.createdAt, id: last.id }, FILE_BATCH);
  }
  const name = (id: number) => names.get(id) ?? UNKNOWN;
  let after: string | null = null;
  for (;;) {
    if (stopped()) return;
    const rows = await history.listForward(organisationId, claimId, after, FILE_BATCH);
    const entries = toEntries(rows);
    const missing = personIdsOf(entries).filter((id) => !asked.has(id));
    if (missing.length > 0) {
      if (stopped()) return;
      for (const id of missing) asked.add(id);
      for (const person of await history.names(organisationId, missing)) names.set(person.id, person.name);
    }
    if (entries.length > 0) yield historyRows(entries, name);
    const last = rows.at(-1);
    if (rows.length < FILE_BATCH || last === undefined) break;
    after = last.id;
  }
  yield endRow();
}

/** `signal` stops the reading once the download is stopped; `now` is when the download started. */
export type HistoryFileOptions = { signal?: AbortSignal | undefined; now?: Date | undefined };

/**
 * The history file of a claim of the person's organisation. The organisation, the claim id and the claim are checked
 * before anything of the history is read; a claim of another organisation is as unknown as one that does not exist.
 * Everything up to the first batch of documents is read here, so a failure until then can still answer as JSON. Once
 * the signal aborts, no further query starts.
 */
export async function prepareHistoryFile(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  { find, claims, history }: HistoryFileParts,
  { signal, now = new Date() }: HistoryFileOptions = {},
): Promise<HistoryFile | ErrorAnswer> {
  signal?.throwIfAborted();
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  signal?.throwIfAborted();
  const claim = await claims.find(checked.id, id);
  if (claim === undefined) return apiError("not_found");
  signal?.throwIfAborted();
  const names = new Map((await history.names(checked.id, [checked.personId])).map((person) => [person.id, person.name]));
  signal?.throwIfAborted();
  const firstDocuments = await history.documents(checked.id, id, null, FILE_BATCH);
  return {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": contentDisposition("attachment", historyFileName(id, now)),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    },
    head: headRows(claim, names.get(checked.personId) ?? UNKNOWN, now),
    firstDocuments,
    rest: restOf(checked.id, id, history, firstDocuments, names, new Set([checked.personId]), signal),
  };
}
