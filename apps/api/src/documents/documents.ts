import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DatabaseError } from "pg";
import { z } from "zod";
import type { Answer, ClaimStore } from "../claims.js";
import { type AuditActor, auditedWrite } from "../audit.js";
import type { Transaction } from "../database.js";
import { apiError, type ErrorAnswer } from "../errors.js";
import type { Query } from "../fill-database.js";
import { currentRequestId, log } from "../log.js";
import { checkOrganisation, type FindOrganisation, readId } from "../organisations.js";
import type { Permission } from "../roles.js";
import { cleanImage, ImageRefused } from "./clean-image.js";
import { detectType } from "./file-type.js";
import { documentKey, type FileStore, inStorage, StorageFailed } from "./file-store.js";
import { errorCode, logError } from "../database.js";

/** What a document is kept as: a PDF as it came, every image as a cleaned WebP. */
export const STORED_TYPES = ["application/pdf", "image/webp"] as const;
export type StoredType = (typeof STORED_TYPES)[number];

/** A document as the API gives it. */
export type ClaimDocument = {
  id: string;
  claimId: number;
  fileName: string;
  contentType: StoredType;
  sizeBytes: number;
  createdAt: string;
};

export type NewDocument = Omit<ClaimDocument, "createdAt"> & { tenantId: number; uploaderEmail: string };

export type DocumentStore = {
  /** The claim's documents, newest first. */
  list(tenantId: number, claimId: number): Promise<ClaimDocument[]>;
  find(tenantId: number, claimId: number, documentId: string): Promise<ClaimDocument | undefined>;
  /**
   * Stores the row, uploaded by the person of the tenant with this email. Nothing when there is no such person. `actor`
   * is who the history names.
   */
  add(document: NewDocument, actor: AuditActor): Promise<ClaimDocument | undefined>;
};

const COLUMNS = `
  id,
  claim_id AS "claimId",
  file_name AS "fileName",
  content_type AS "contentType",
  size_bytes AS "sizeBytes",
  created_at AS "createdAt"
`;

const LIST = `SELECT ${COLUMNS} FROM documents WHERE tenant_id = $1 AND claim_id = $2 ORDER BY created_at DESC, id DESC`;

const FIND = `SELECT ${COLUMNS} FROM documents WHERE tenant_id = $1 AND claim_id = $2 AND id = $3`;

// The person is looked up inside the tenant, so a document can only ever name someone of its own organisation.
const ADD = `
  INSERT INTO documents (id, tenant_id, claim_id, file_name, content_type, size_bytes, uploaded_by)
  SELECT $1::uuid, $2::int, $3::int, $4::text, $5::text, $6::int, people.id
  FROM people
  WHERE people.tenant_id = $2 AND people.email = $7
  RETURNING ${COLUMNS}
`;

const documentRow = z.object({
  id: z.string(),
  claimId: z.int(),
  fileName: z.string(),
  contentType: z.enum(STORED_TYPES),
  sizeBytes: z.int(),
  createdAt: z.date().transform((date) => date.toISOString()),
});

const readRows = (rows: unknown[]): ClaimDocument[] => rows.map((row) => documentRow.parse(row));

/**
 * The documents in the database. An upload runs in a transaction of its own, which tells the triggers of the database
 * who writes and in which request; the triggers then write the history.
 */
export function createDocumentStore(query: Query, transaction: Transaction, requestId: () => string | undefined = currentRequestId): DocumentStore {
  return {
    async list(tenantId, claimId) {
      return readRows((await query(LIST, [tenantId, claimId])).rows);
    },
    async find(tenantId, claimId, documentId) {
      return readRows((await query(FIND, [tenantId, claimId, documentId])).rows)[0];
    },
    async add({ id, tenantId, claimId, fileName, contentType, sizeBytes, uploaderEmail }, actor) {
      const values = [id, tenantId, claimId, fileName, contentType, sizeBytes, uploaderEmail.trim().toLowerCase()];
      const { rows } = await auditedWrite(transaction, actor, requestId(), ADD, values);
      return readRows(rows)[0];
    },
  };
}

export const NAME_LIMIT = 200;

/** The largest file kept, as it came and as it is kept. */
export const SIZE_LIMIT = 10 * 1024 * 1024;

/**
 * The name a person gave the file, safe to show and to send back in a header: no folders, no control characters, none
 * of the characters that files may not have on common systems, and at most 200 characters.
 */
export function cleanFileName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? "";
  const cleaned = last
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}"*:<>?|]/gu, "")
    .trim();
  const short = Array.from(cleaned).slice(0, NAME_LIMIT).join("").trim();
  return /^\.*$/.test(short) ? "document" : short;
}

const EXTENSIONS: Record<StoredType, string> = { "application/pdf": "pdf", "image/webp": "webp" };

/** The name with the extension of the type it is kept as, such as a photo that is now a WebP. */
export function nameForType(fileName: string, contentType: StoredType): string {
  const base = fileName.replace(/\.[^.\s]{1,10}$/, "") || "document";
  return `${base}.${EXTENSIONS[contentType]}`;
}

/** A Content-Disposition header: a plain name for old browsers, and the full name encoded as RFC 6266 describes. */
export function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/** One file of a request, as read into memory. */
export type Upload = { name: string; bytes: Buffer };

/** Reads the file of the request. Only called once every check passed. */
export type ReadUpload = () => Promise<Upload | ErrorAnswer>;

/** Lets one upload through at a time. `enter` gives the way out, or nothing while another upload runs. */
export type UploadGate = { enter(): (() => void) | undefined };

export function createUploadGate(): UploadGate {
  let busy = false;
  return {
    enter() {
      if (busy) return undefined;
      busy = true;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        busy = false;
      };
    },
  };
}

export type DocumentParts = {
  find: FindOrganisation;
  claims: ClaimStore;
  documents: DocumentStore;
  /** Missing on AWS without a bucket: then nothing can be uploaded or opened. */
  files: FileStore | undefined;
  gate: UploadGate;
  /** The largest file kept after cleaning. Only a test sets another. */
  sizeLimit?: number;
};

/** The organisation and claim of the address, when both are the person's and their role has the permission. */
async function checkClaim(email: string, organisationId: unknown, claimId: unknown, permission: Permission, { find, claims }: DocumentParts) {
  const checked = await checkOrganisation(email, organisationId, find, permission);
  if (!checked.ok) return checked;
  const id = readId(claimId);
  const claim = id === undefined ? undefined : await claims.find(checked.id, id);
  return claim === undefined
    ? { ok: false as const, answer: apiError("not_found") }
    : { ok: true as const, tenantId: checked.id, claimId: claim.id, personId: checked.personId };
}

/** The file as it is kept, or the answer that refuses it. */
async function prepare(upload: Upload, sizeLimit: number): Promise<{ bytes: Buffer; contentType: StoredType } | ErrorAnswer> {
  const type = detectType(upload.bytes);
  if (type === undefined) return apiError("unsupported_file");
  if (type === "application/pdf") return { bytes: upload.bytes, contentType: type };
  try {
    const bytes = await cleanImage(upload.bytes);
    // A grainy photo can grow as a WebP, so the limit holds for what is kept as well.
    if (bytes.length > sizeLimit) return apiError("file_too_large", { message: "This image is over 10 MB once converted. Choose a smaller image." });
    return { bytes, contentType: "image/webp" };
  } catch (error) {
    if (!(error instanceof ImageRefused)) throw error;
    if (error.reason === "too_many_pixels") return apiError("file_too_large", { message: "Choose an image of up to 16 megapixels." });
    if (error.reason === "too_deep") return apiError("unsupported_file", { message: "Choose an image with 8 bits per colour, such as a normal photo." });
    return apiError("unsupported_file", { message: "This image cannot be read. Choose another PDF, JPEG or PNG file." });
  }
}

/**
 * Logs a failure of a documents route by where it happened: the store of the files gets an event of its own, so the
 * alarm on database errors never counts it. Only the code is logged, never the text, which can name a key or a host.
 */
export function logDocumentFailure(error: unknown): void {
  if (error instanceof StorageFailed) log.error({ event: "document_storage_error", code: errorCode(error.cause) }, "document store error");
  else logError(error);
}

/** Which side ended a download first: the client, such as a closed tab, or the store's stream. */
export type FirstFailure = "client" | "store";

/**
 * Logs a download that stopped after its first bytes. The code alone cannot tell the sides apart, since a reset of the
 * store's connection and a client that went away can both end in ECONNRESET, so the side that failed first decides.
 */
export function logDownloadFailure(error: unknown, first: FirstFailure): void {
  const code = errorCode(error);
  if (first === "client") log.info({ event: "document_download_aborted", code }, "download ended by the client");
  else log.error({ event: "document_storage_error", code }, "document store error");
}

/** Sends the file to the answer, and logs by which side failed first when it stops early. */
export async function streamFile(body: Readable, answer: Writable): Promise<void> {
  let first: FirstFailure | undefined;
  const storeFailed = () => {
    first ??= "store";
  };
  const answerClosed = () => {
    if (!answer.writableFinished) first ??= "client";
  };
  // The visitor may have left while the file was being opened: then nothing is sent and the store is not blamed.
  if (answer.destroyed || answer.writableEnded) {
    body.destroy();
    logDownloadFailure(new Error("The visitor left before the file was sent."), "client");
    return;
  }
  body.once("error", storeFailed);
  answer.once("close", answerClosed);
  try {
    await pipeline(body, answer);
  } catch (error) {
    logDownloadFailure(error, first ?? "store");
  } finally {
    body.off("error", storeFailed);
    answer.off("close", answerClosed);
  }
}

/** True only when PostgreSQL itself refused the statement, so the row was surely not written. */
export const refusedByDatabase = (error: unknown): boolean => error instanceof DatabaseError;

const isErrorAnswer = (value: object): value is ErrorAnswer => "status" in value && "body" in value;

/**
 * Takes a file onto a claim. The file is stored first and its row second. When PostgreSQL refuses the row, the file
 * is removed again; after a time limit or a lost connection it stays, because the row may have been written.
 */
export async function answerUpload(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  read: ReadUpload,
  parts: DocumentParts,
  makeId: () => string = randomUUID,
): Promise<Answer<ClaimDocument>> {
  const checked = await checkClaim(email, organisationId, claimId, "documents.upload", parts);
  if (!checked.ok) return checked.answer;
  const { files } = parts;
  if (files === undefined) return apiError("unavailable");
  const leave = parts.gate.enter();
  if (leave === undefined) return apiError("busy");
  try {
    const upload = await read();
    if (isErrorAnswer(upload)) return upload;
    const prepared = await prepare(upload, parts.sizeLimit ?? SIZE_LIMIT);
    if (isErrorAnswer(prepared)) return prepared;

    const id = makeId();
    const key = documentKey(checked.tenantId, checked.claimId, id);
    await inStorage(() => files.put(key, prepared.bytes, prepared.contentType));
    const removeFile = () =>
      files.remove(key).catch((error: unknown) => {
        log.warn({ event: "document_cleanup_failed", reason: error instanceof Error ? error.name : "unknown" }, "a file without a row stays");
      });
    let added: ClaimDocument | undefined;
    try {
      added = await parts.documents.add(
        {
          id,
          tenantId: checked.tenantId,
          claimId: checked.claimId,
          fileName: cleanFileName(upload.name),
          contentType: prepared.contentType,
          sizeBytes: prepared.bytes.length,
          uploaderEmail: email,
        },
        { kind: "person", personId: checked.personId },
      );
    } catch (error) {
      if (refusedByDatabase(error)) await removeFile();
      throw error;
    }
    if (added === undefined) {
      await removeFile();
      return apiError("no_organisation");
    }
    return { status: 201, body: added };
  } finally {
    leave();
  }
}

/**
 * The claim's documents. `uploads` is false where no store is set up, as on AWS without a bucket, so the web app hides
 * the upload instead of offering one that is refused. A web app that does not know the field simply ignores it.
 */
export async function answerDocumentList(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  parts: DocumentParts,
): Promise<Answer<{ data: ClaimDocument[]; uploads: boolean }>> {
  const checked = await checkClaim(email, organisationId, claimId, "claims.view", parts);
  if (!checked.ok) return checked.answer;
  return { status: 200, body: { data: await parts.documents.list(checked.tenantId, checked.claimId), uploads: parts.files !== undefined } };
}

const DOCUMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A file to send, with the headers that go with it. */
export type OpenedDocument = { status: 200; headers: Record<string, string>; body: Readable };

/**
 * The file of a document of the person's organisation. Images, which were cleaned, open in the browser unless a
 * download is asked for; PDFs, which were not, are always downloaded. The sandbox keeps either from running anything.
 */
export async function openDocument(
  email: string,
  organisationId: unknown,
  claimId: unknown,
  documentId: unknown,
  download: boolean,
  parts: DocumentParts,
): Promise<OpenedDocument | ErrorAnswer> {
  const checked = await checkClaim(email, organisationId, claimId, "claims.view", parts);
  if (!checked.ok) return checked.answer;
  if (typeof documentId !== "string" || !DOCUMENT_ID.test(documentId)) return apiError("not_found");
  const document = await parts.documents.find(checked.tenantId, checked.claimId, documentId);
  if (document === undefined) return apiError("not_found");
  if (parts.files === undefined) return apiError("unavailable");
  const { files } = parts;
  const body = await inStorage(() => files.open(documentKey(checked.tenantId, checked.claimId, document.id)));
  if (body === undefined) return apiError("not_found");
  const inline = document.contentType === "image/webp" && !download;
  return {
    status: 200,
    headers: {
      "Content-Type": document.contentType,
      "Content-Length": String(document.sizeBytes),
      "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", nameForType(document.fileName, document.contentType)),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
      "Cache-Control": "private, no-store",
    },
    body,
  };
}
