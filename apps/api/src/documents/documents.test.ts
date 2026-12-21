import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { DatabaseError } from "pg";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditActor } from "../audit.js";
import type { Claim, ClaimStore } from "../claims.js";
import type { Transaction } from "../database.js";
import type { Query } from "../fill-database.js";
import type { FindOrganisation, Membership } from "../organisations.js";
import { ROLES } from "../roles.js";
import {
  answerDocumentList,
  answerUpload,
  type ClaimDocument,
  cleanFileName,
  contentDisposition,
  createDocumentStore,
  createUploadGate,
  type DocumentParts,
  type DocumentStore,
  logDocumentFailure,
  logDownloadFailure,
  nameForType,
  openDocument,
  streamFile,
  type Upload,
} from "./documents.js";
import { type FileStore, StorageFailed } from "./file-store.js";

const ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

/** Jordan (manager) and Quinn (admin) are in organisation 1, which has claim 4. Riley is in organisation 2, which has none. */
const MEMBERS: Record<string, Membership> = {
  "jordan@example.com": { id: 1, name: "Umbrella & Sons", role: "manager", personId: 1 },
  "quinn@example.com": { id: 1, name: "Umbrella & Sons", role: "admin", personId: 5 },
  "riley@example.com": { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 },
};
const find: FindOrganisation = async (email) => MEMBERS[email];
const claims: ClaimStore = {
  list: async () => [],
  find: async (tenant, id) => (tenant === 1 && id === 4 ? ({ id: 4 } as Claim) : undefined),
  file: async () => undefined,
  decide: async () => undefined,
  owners: async () => [],
  findOwner: async () => undefined,
  take: async () => undefined,
  assign: async () => undefined,
  editDetails: async () => undefined,
  moveStage: async () => undefined,
};

function memoryFiles() {
  const kept = new Map<string, { bytes: Buffer; contentType: string }>();
  const files: FileStore = {
    put: vi.fn(async (key: string, bytes: Buffer, contentType: string) => void kept.set(key, { bytes, contentType })),
    open: vi.fn(async (key: string) => {
      const file = kept.get(key);
      return file && Readable.from([file.bytes]);
    }),
    remove: vi.fn(async (key: string) => void kept.delete(key)),
  };
  return { kept, files };
}

function memoryRows(fail?: unknown) {
  const rows: (ClaimDocument & { tenantId: number; uploaderEmail: string; actor: AuditActor })[] = [];
  const documents: DocumentStore = {
    list: async (tenant, claim) => rows.filter((row) => row.tenantId === tenant && row.claimId === claim).reverse(),
    find: async (tenant, claim, id) => rows.find((row) => row.tenantId === tenant && row.claimId === claim && row.id === id),
    add: async (document, actor) => {
      if (fail !== undefined) throw fail;
      const row = { ...document, actor, createdAt: "2026-12-01T10:00:00.000Z" };
      rows.push(row);
      return row;
    },
  };
  return { rows, documents };
}

function setup(fail?: unknown) {
  const { kept, files } = memoryFiles();
  const { rows, documents } = memoryRows(fail);
  const parts: DocumentParts = { find, claims, documents, files, gate: createUploadGate() };
  return { kept, files, rows, parts };
}

const reading = (upload: Upload) => vi.fn(async () => upload);
const upload = (parts: DocumentParts, file: Upload, email = "jordan@example.com", claim = "4") => answerUpload(email, "1", claim, reading(file), parts, () => ID);

beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => vi.restoreAllMocks());

describe("an upload", () => {
  it("stores a PDF as it is under the key of the organisation and claim, then its row", async () => {
    const { kept, rows, parts } = setup();
    const answer = await upload(parts, { name: "Made-up repair quote.pdf", bytes: PDF });
    expect(answer).toEqual({
      status: 201,
      body: expect.objectContaining({ id: ID, claimId: 4, fileName: "Made-up repair quote.pdf", contentType: "application/pdf", sizeBytes: PDF.length }),
    });
    expect([...kept.keys()]).toEqual([`organisations/1/claims/4/documents/${ID}`]);
    expect(kept.get(`organisations/1/claims/4/documents/${ID}`)).toEqual({ bytes: PDF, contentType: "application/pdf" });
    expect(rows[0]).toMatchObject({ tenantId: 1, claimId: 4, uploaderEmail: "jordan@example.com", actor: { kind: "person", personId: 1 } });
  });

  it("stores an image as a cleaned WebP", async () => {
    const { kept, parts } = setup();
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#00aa55" } }).png().toBuffer();
    const answer = await upload(parts, { name: "made-up-roof.png", bytes: png });
    expect(answer).toMatchObject({ status: 201, body: { contentType: "image/webp", fileName: "made-up-roof.png" } });
    const stored = kept.get(`organisations/1/claims/4/documents/${ID}`);
    expect(stored?.contentType).toBe("image/webp");
    expect((await sharp(stored?.bytes).metadata()).format).toBe("webp");
  });

  it.each([
    ["a text file named like a PDF", Buffer.from("Made-up notes"), 415, "unsupported_file"],
    ["an empty file", Buffer.alloc(0), 415, "unsupported_file"],
    ["a broken JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]), 415, "unsupported_file"],
  ])("refuses %s and stores nothing", async (_name, bytes, status, code) => {
    const { kept, rows, parts } = setup();
    const answer = await upload(parts, { name: "made-up.pdf", bytes });
    expect([answer.status, "body" in answer && "error" in answer.body ? answer.body.error.code : undefined]).toEqual([status, code]);
    expect([kept.size, rows.length]).toEqual([0, 0]);
  });

  it("refuses an image bomb with the pixel limit", async () => {
    const { kept, parts } = setup();
    const bomb = await sharp({ create: { width: 5_000, height: 5_000, channels: 3, background: "#ffffff" } }).png({ compressionLevel: 9 }).toBuffer();
    expect(await upload(parts, { name: "made-up.png", bytes: bomb })).toMatchObject({ status: 413, body: { error: { code: "file_too_large" } } });
    expect(kept.size).toBe(0);
  });

  it("refuses an image that is over the limit once converted, and stores nothing", async () => {
    const { kept, rows, parts } = setup();
    // Made-up noise: small as a coarse JPEG, larger as a WebP.
    const noise = randomBytes(200 * 200 * 3);
    const grainy = await sharp(noise, { raw: { width: 200, height: 200, channels: 3 } }).jpeg({ quality: 30 }).toBuffer();
    const limit = grainy.length + 1_000;
    const answer = await upload({ ...parts, sizeLimit: limit }, { name: "made-up-grain.jpg", bytes: grainy });
    expect(answer).toMatchObject({ status: 413, body: { error: { code: "file_too_large", message: expect.stringMatching(/once converted/) } } });
    expect([kept.size, rows.length]).toEqual([0, 0]);
  });

  it("passes on what reading the file answered, such as a file that is too large", async () => {
    const { parts } = setup();
    const tooLarge = { status: 413, body: { error: { code: "file_too_large" as const, message: "Too large." } } };
    expect(await answerUpload("jordan@example.com", "1", "4", async () => tooLarge, parts)).toBe(tooLarge);
  });

  it("is 404 for a claim of another organisation, and never reads the file", async () => {
    const { parts } = setup();
    for (const [email, organisation, claim] of [
      ["riley@example.com", "1", "4"],
      ["riley@example.com", "2", "4"],
      ["jordan@example.com", "1", "5"],
      ["jordan@example.com", "1", "abc"],
    ] as const) {
      const read = reading({ name: "made-up.pdf", bytes: PDF });
      expect((await answerUpload(email, organisation, claim, read, parts)).status).toBe(404);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("is 403 not_permitted for an admin, never reads the file, and leaves the way free", async () => {
    const { parts, kept } = setup();
    const read = reading({ name: "made-up.pdf", bytes: PDF });
    expect(await answerUpload("quinn@example.com", "1", "4", read, parts)).toEqual({
      status: 403,
      body: { error: { code: "not_permitted", message: "Your role does not allow this." } },
    });
    expect(read).not.toHaveBeenCalled();
    expect(kept.size).toBe(0);
    expect((await upload(parts, { name: "made-up.pdf", bytes: PDF })).status).toBe(201);
  });

  it("takes one at a time, and the next once the first is done", async () => {
    const { parts } = setup();
    let finish: ((upload: Upload) => void) | undefined;
    const first = answerUpload("jordan@example.com", "1", "4", () => new Promise<Upload>((resolve) => (finish = resolve)), parts, () => ID);
    // The first is reading its file.
    await vi.waitFor(() => expect(finish).toBeDefined());
    const second = reading({ name: "made-up.pdf", bytes: PDF });
    expect(await answerUpload("jordan@example.com", "1", "4", second, parts)).toMatchObject({ status: 429, body: { error: { code: "busy" } } });
    expect(second).not.toHaveBeenCalled();
    finish?.({ name: "made-up.pdf", bytes: PDF });
    expect((await first).status).toBe(201);
    expect((await upload(parts, { name: "made-up.pdf", bytes: PDF }, "jordan@example.com")).status).toBe(201);
  });

  it("is 503 without a store, as on AWS without a bucket", async () => {
    const { parts } = setup();
    const read = reading({ name: "made-up.pdf", bytes: PDF });
    expect(await answerUpload("jordan@example.com", "1", "4", read, { ...parts, files: undefined })).toMatchObject({ status: 503 });
    expect(read).not.toHaveBeenCalled();
  });

  it("removes the file again when PostgreSQL refuses the row", async () => {
    const refusal = Object.assign(new DatabaseError("made-up refusal", 0, "error"), { code: "23503" });
    const { kept, files, parts } = setup(refusal);
    await expect(upload(parts, { name: "made-up.pdf", bytes: PDF })).rejects.toBe(refusal);
    expect(files.remove).toHaveBeenCalledOnce();
    expect(kept.size).toBe(0);
  });

  it("removes the file again when the history refuses the row, which undoes the row with it", async () => {
    const refusal = Object.assign(new DatabaseError("audit: the person is not of this organisation", 0, "error"), { code: "P0001" });
    const { kept, files, parts } = setup(refusal);
    await expect(upload(parts, { name: "made-up.pdf", bytes: PDF })).rejects.toBe(refusal);
    expect(files.remove).toHaveBeenCalledOnce();
    expect(kept.size).toBe(0);
  });

  it("keeps the file after a time limit or a lost connection, because the row may be written", async () => {
    const { kept, files, parts } = setup(new Error("Query read timeout"));
    await expect(upload(parts, { name: "made-up.pdf", bytes: PDF })).rejects.toThrow("timeout");
    expect(files.remove).not.toHaveBeenCalled();
    expect(kept.size).toBe(1);
  });

  it("frees the way for the next upload after a failure", async () => {
    const { parts } = setup(new Error("made up"));
    await expect(upload(parts, { name: "made-up.pdf", bytes: PDF })).rejects.toThrow();
    const next = reading({ name: "made-up.pdf", bytes: PDF });
    await expect(answerUpload("jordan@example.com", "1", "4", next, parts)).rejects.toThrow();
    expect(next).toHaveBeenCalled();
  });
});

describe("the list and the files", () => {
  async function withOneDocument() {
    const made = setup();
    await upload(made.parts, { name: "Made-up repair quote.pdf", bytes: PDF });
    return made;
  }

  it("lists the claim's documents, and 404 for another organisation", async () => {
    const { parts } = await withOneDocument();
    const list = await answerDocumentList("jordan@example.com", "1", "4", parts);
    expect(list).toMatchObject({ status: 200, body: { data: [{ id: ID, fileName: "Made-up repair quote.pdf" }] } });
    expect((await answerDocumentList("riley@example.com", "1", "4", parts)).status).toBe(404);
    expect((await answerDocumentList("riley@example.com", "2", "4", parts)).status).toBe(404);
  });

  it("says whether uploads work, and still lists without a store", async () => {
    const { parts } = await withOneDocument();
    expect(await answerDocumentList("jordan@example.com", "1", "4", parts)).toMatchObject({ body: { uploads: true } });
    const without = await answerDocumentList("jordan@example.com", "1", "4", { ...parts, files: undefined });
    expect(without).toMatchObject({ status: 200, body: { uploads: false, data: [{ id: ID }] } });
  });

  it("sends a PDF as a download, sandboxed and never kept", async () => {
    const { parts } = await withOneDocument();
    const opened = await openDocument("jordan@example.com", "1", "4", ID, false, parts);
    if (!("headers" in opened)) throw new Error("The document did not open.");
    expect(opened.headers).toEqual({
      "Content-Type": "application/pdf",
      "Content-Length": String(PDF.length),
      "Content-Disposition": `attachment; filename="Made-up repair quote.pdf"; filename*=UTF-8''Made-up%20repair%20quote.pdf`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    });
    expect(await text(opened.body)).toBe(PDF.toString());
  });

  it("opens an image in the browser, unless a download is asked for, with the name of a WebP", async () => {
    const { parts } = setup();
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#aa5500" } }).jpeg().toBuffer();
    await upload(parts, { name: "made-up-ceiling.jpg", bytes: jpeg });
    const shown = await openDocument("jordan@example.com", "1", "4", ID, false, parts);
    const saved = await openDocument("jordan@example.com", "1", "4", ID, true, parts);
    expect("headers" in shown && shown.headers["Content-Disposition"]).toMatch(/^inline; filename="made-up-ceiling\.webp"/);
    expect("headers" in saved && saved.headers["Content-Disposition"]).toMatch(/^attachment; filename="made-up-ceiling\.webp"/);
  });

  it("is 404 for another organisation, another claim or an unknown document", async () => {
    const { parts } = await withOneDocument();
    for (const [email, organisation, claim, id] of [
      ["riley@example.com", "1", "4", ID],
      ["riley@example.com", "2", "4", ID],
      ["jordan@example.com", "1", "5", ID],
      ["jordan@example.com", "1", "4", "0b8f1c2e-3d4a-4b5c-8d6e-000000000000"],
      ["jordan@example.com", "1", "4", "../made-up"],
    ] as const) {
      expect((await openDocument(email, organisation, claim, id, false, parts)).status).toBe(404);
    }
  });

  it.each(ROLES)("lists and opens for a %s", async (role) => {
    const { parts } = await withOneDocument();
    const asRole = { ...parts, find: async () => ({ id: 1, name: "Umbrella & Sons", role, personId: 9 }) };
    expect((await answerDocumentList("made-up@example.com", "1", "4", asRole)).status).toBe(200);
    expect((await openDocument("made-up@example.com", "1", "4", ID, false, asRole)).status).toBe(200);
  });

  it("is 503 without a store", async () => {
    const { parts } = await withOneDocument();
    expect((await openDocument("jordan@example.com", "1", "4", ID, false, { ...parts, files: undefined })).status).toBe(503);
  });
});

describe("the names of files", () => {
  it.each([
    ["Made-up quote.pdf", "Made-up quote.pdf"],
    ["C:\\made-up\\folder\\roof.jpg", "roof.jpg"],
    ["../../made-up/roof.png", "roof.png"],
    ['made"up<>:*?|\u0000\u202e.pdf', "madeup.pdf"],
    ["  made   up\tfile.pdf ", "made up file.pdf"],
    ["", "document"],
    ["..", "document"],
    ["Ünïcode café.pdf", "Ünïcode café.pdf"],
  ])("cleans %j to %j", (name, cleaned) => {
    expect(cleanFileName(name)).toBe(cleaned);
  });

  it("keeps at most 200 characters", () => {
    expect(Array.from(cleanFileName(`${"é".repeat(300)}.pdf`))).toHaveLength(200);
  });

  it("takes the extension of the stored type", () => {
    expect(nameForType("roof.JPG", "image/webp")).toBe("roof.webp");
    expect(nameForType("roof", "image/webp")).toBe("roof.webp");
    expect(nameForType("quote.final.pdf", "application/pdf")).toBe("quote.final.pdf");
  });

  it("is sent plainly and encoded in the header", () => {
    expect(contentDisposition("inline", 'café "roof".webp')).toBe(`inline; filename="caf_ _roof_.webp"; filename*=UTF-8''caf%C3%A9%20%22roof%22.webp`);
  });
});

describe("the rows", () => {
  it("are asked for inside the tenant and claim, and the uploader is found inside the tenant", async () => {
    const asked: { sql: string; values: unknown[] | undefined }[] = [];
    const query: Query = async (sql, values) => {
      asked.push({ sql, values });
      return {
        rows: [{ id: ID, claimId: 4, fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 10, createdAt: new Date("2026-12-01T10:00:00Z") }],
      };
    };
    const store = createDocumentStore(query, async (work) => work(query));
    expect(await store.list(1, 4)).toEqual([{ id: ID, claimId: 4, fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 10, createdAt: "2026-12-01T10:00:00.000Z" }]);
    await store.find(1, 4, ID);
    await store.add(
      { id: ID, tenantId: 1, claimId: 4, fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 10, uploaderEmail: "Jordan@Example.com" },
      { kind: "person", personId: 1 },
    );
    expect(asked[0]?.sql).toMatch(/WHERE tenant_id = \$1 AND claim_id = \$2 ORDER BY created_at DESC/);
    expect(asked[1]?.values).toEqual([1, 4, ID]);
    expect(asked[3]?.sql).toMatch(/WHERE people\.tenant_id = \$2 AND people\.email = \$7/);
    expect(asked[3]?.values?.at(-1)).toBe("jordan@example.com");
  });

  it("are added in a transaction of their own that names the person and the request first; reads are not", async () => {
    const said: { where: string; sql: string; values: unknown[] | undefined }[] = [];
    const ends: string[] = [];
    const ask = (where: string): Query => async (sql, values) => {
      said.push({ where, sql, values });
      return { rows: [] };
    };
    const transaction: Transaction = async (work) => {
      const result = await work(ask("inside"));
      ends.push("commit");
      return result;
    };
    const store = createDocumentStore(ask("outside"), transaction, () => "made-up-request");
    await store.list(1, 4);
    await store.find(1, 4, ID);
    expect(ends).toEqual([]);
    await store.add({ id: ID, tenantId: 1, claimId: 4, fileName: "made-up.pdf", contentType: "application/pdf", sizeBytes: 10, uploaderEmail: "jordan@example.com" }, {
      kind: "person",
      personId: 1,
    });
    expect(ends).toEqual(["commit"]);
    expect(said.map(({ where }) => where)).toEqual(["outside", "outside", "inside", "inside"]);
    expect(said[2]?.sql).toContain("set_config('rainy_day.actor_type', $1, true)");
    expect(said[2]?.values).toEqual(["person", "1", "made-up-request"]);
    expect(said[3]?.sql).toContain("INSERT INTO documents");
    expect(said.every(({ sql }) => !sql.includes("audit"))).toBe(true);
  });
});

describe("the logs of a failure", () => {
  function logged(work: () => void): Record<string, unknown>[] {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    work();
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it("names the store, not the database, when the store fails", () => {
    const lines = logged(() => logDocumentFailure(new StorageFailed(Object.assign(new Error("made up at organisations/1"), { code: "ENOSPC" }))));
    expect(lines).toEqual([expect.objectContaining({ level: "error", event: "document_storage_error", code: "ENOSPC" })]);
    expect(JSON.stringify(lines)).not.toContain("organisations/");
  });

  it("still names the database for a failure of the database", () => {
    expect(logged(() => logDocumentFailure(Object.assign(new Error("made up"), { code: "ECONNREFUSED" })))).toEqual([
      expect.objectContaining({ event: "database_error", code: "ECONNREFUSED" }),
    ]);
  });

  it("counts a download by the side that failed first, whatever the code", () => {
    const reset = () => Object.assign(new Error("made up"), { code: "ECONNRESET" });
    expect(logged(() => logDownloadFailure(reset(), "client"))).toEqual([expect.objectContaining({ level: "info", event: "document_download_aborted" })]);
    expect(logged(() => logDownloadFailure(reset(), "store"))).toEqual([
      expect.objectContaining({ level: "error", event: "document_storage_error", code: "ECONNRESET" }),
    ]);
  });

  it("blames the store when its stream breaks first, also with a code a client could cause", async () => {
    const sent: Buffer[] = [];
    const answer = new Writable({
      write(chunk: Buffer, _encoding, done) {
        sent.push(chunk);
        done();
      },
    });
    let pushed = false;
    const body = new Readable({
      read() {
        if (pushed) return void this.destroy(Object.assign(new Error("made up"), { code: "ECONNRESET" }));
        pushed = true;
        this.push(Buffer.from("%PDF-1.7 made up"));
      },
    });
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    await streamFile(body, answer);
    expect(sent.length).toBe(1);
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
      expect.objectContaining({ event: "document_storage_error", code: "ECONNRESET" }),
    ]);
  });

  it("blames the client when the answer closes first", async () => {
    const answer = new Writable({ write: (_chunk, _encoding, done) => done() });
    const body = new Readable({ read() {} });
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    const streaming = streamFile(body, answer);
    answer.destroy();
    await streaming;
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([expect.objectContaining({ event: "document_download_aborted" })]);
  });
  it("blames the client and sends nothing when it left while the file was being opened", async () => {
    const answer = new Writable({ write: (_chunk, _encoding, done) => done() });
    answer.destroy();
    const body = new Readable({ read() {} });
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    await streamFile(body, answer);
    expect(body.destroyed).toBe(true);
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([expect.objectContaining({ event: "document_download_aborted" })]);
  });
});
