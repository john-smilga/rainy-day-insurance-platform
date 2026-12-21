import { api } from "./api";
import { readApiError } from "./claims";

/** What the API keeps a document as: a PDF as it came, every image as a cleaned WebP. */
export const STORED_TYPES = ["application/pdf", "image/webp"] as const;
export type StoredType = (typeof STORED_TYPES)[number];

const isStoredType = (value: unknown): value is StoredType => STORED_TYPES.some((type) => type === value);

/** A document on a claim, as the API gives it. */
export interface ClaimDocument {
  id: string;
  claimId: number;
  fileName: string;
  contentType: StoredType;
  sizeBytes: number;
  createdAt: string;
}

/** The largest file the API takes, so a person learns it before waiting for an upload. */
export const SIZE_LIMIT = 10 * 1024 * 1024;
export const ACCEPTED = "application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png";

const TIMEOUT_MS = 8_000;
// A file of 10 MB on a slow connection.
const UPLOAD_TIMEOUT_MS = 120_000;

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

export function isDocument(value: unknown): value is ClaimDocument {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  return (
    ["id", "fileName", "createdAt"].every((name) => typeof fields.get(name) === "string") &&
    isStoredType(fields.get("contentType")) &&
    Number.isInteger(fields.get("claimId")) &&
    Number.isInteger(fields.get("sizeBytes"))
  );
}

/**
 * What the list came to. "not-available" is any 404: the claim itself was just loaded, so a 404 here is an API without
 * documents, such as an older one. `uploads` is false only when the API says it has nowhere to keep a new file.
 */
export type DocumentList =
  | { kind: "loaded"; documents: ClaimDocument[]; uploads: boolean }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "failed" };

const documentsAddress = (organisationId: number, claimId: number) => `/api/v1/organisations/${organisationId}/claims/${claimId}/documents`;

async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

export async function loadDocuments(organisationId: number, claimId: number, signal: AbortSignal): Promise<DocumentList> {
  try {
    const response = await api(documentsAddress(organisationId, claimId), { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const fields = fieldsOf(await bodyOf(response));
    const data = fields?.get("data");
    if (response.ok && Array.isArray(data) && data.every(isDocument)) return { kind: "loaded", documents: data, uploads: fields?.get("uploads") !== false };
    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/**
 * What an upload came to. "refused" carries the API's message, such as a file that is too large. "unconfirmed" is an
 * answer that never came, or one that is no clear refusal, such as a server error: the file may be stored, so the
 * person checks the list before uploading it again.
 */
export type UploadResult =
  | { kind: "uploaded"; document: ClaimDocument }
  | { kind: "refused"; message: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const UPLOAD_FAILED = "The file could not be uploaded. Reload the page to see whether it arrived, then try again.";

/** The file's own problem, found before sending it. The API checks again and also looks at the bytes. */
export function checkFile(file: Pick<File, "size">): string | undefined {
  if (file.size === 0) return "This file is empty.";
  if (file.size > SIZE_LIMIT) return "Choose a file of up to 10 MB.";
  return undefined;
}

export async function uploadDocument(organisationId: number, claimId: number, file: File): Promise<UploadResult> {
  const form = new FormData();
  form.append("file", file, file.name);
  let response: Response;
  try {
    response = await api(documentsAddress(organisationId, claimId), { method: "POST", body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  } catch {
    // A time limit or a dropped connection: the API may have stored the file all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const body = await bodyOf(response);
  if (response.status === 201) return isDocument(body) ? { kind: "uploaded", document: body } : { kind: "unconfirmed" };
  if (response.status === 404) return { kind: "not-available" };
  // Only these are clear refusals. Any other answer, such as a server error or a gateway that gave up waiting, says
  // nothing about whether the file was stored.
  if (!REFUSALS.has(response.status)) return { kind: "unconfirmed" };
  return { kind: "refused", message: readApiError(body)?.message ?? "The file was not accepted." };
}

const REFUSALS = new Set([400, 403, 413, 415, 429]);

/** The type an answer says it carries, without its parameters. */
const typeOf = (response: Response) => (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();

/**
 * The file of a document, fetched through the API helper so a token that ran out is renewed on the way. Only a file of
 * the type the document was stored as counts; anything else, such as an HTML page, is a failure and is never opened.
 */
export async function fetchDocument(
  organisationId: number,
  claimId: number,
  document: ClaimDocument,
  download: boolean,
  signal: AbortSignal,
): Promise<Blob | undefined> {
  const query = download ? "?download=1" : "";
  try {
    const response = await api(`${documentsAddress(organisationId, claimId)}/${encodeURIComponent(document.id)}/content${query}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
    });
    if (!response.ok || typeOf(response) !== document.contentType) return undefined;
    // Typed by what was stored, never by what the browser might guess from the bytes.
    return new Blob([await response.blob()], { type: document.contentType });
  } catch {
    return undefined;
  }
}

/** A tab opened for a file before it arrived. */
type Tab = { close(): void };

/**
 * Opens documents for one section and hands on each file only while the section is there. When it goes away, every
 * file on its way is cancelled, a late one is dropped, and a blank tab opened for a file that will not come is closed.
 */
export function createDocumentOpener<T extends Tab>(
  fetchFile: (document: ClaimDocument, download: boolean, signal: AbortSignal) => Promise<Blob | undefined>,
  show: (blob: Blob, document: ClaimDocument, tab: T | null) => void,
  fail: (document: ClaimDocument) => void,
) {
  const pending = new Set<AbortController>();
  /** Files that arrived while the session was being checked again, each with what drops it. */
  let held: { deliver: () => void; drop: () => void }[] = [];
  let holding = false;
  let active = false;
  const deliverOrHold = (deliver: () => void, drop: () => void) => {
    if (holding) held.push({ deliver, drop });
    else deliver();
  };
  return {
    start(): void {
      active = true;
    },
    stop(): void {
      active = false;
      for (const controller of pending) controller.abort();
      pending.clear();
      for (const item of held) item.drop();
      held = [];
    },
    /** While the session is checked again, nothing is opened or saved. */
    hold(): void {
      holding = true;
    },
    /** The same person and organisation were confirmed: what arrived meanwhile is opened or saved now. */
    release(): void {
      holding = false;
      const waiting = held;
      held = [];
      for (const item of waiting) item.deliver();
    },
    /** `tab` is the one opened for an image during the click, or null for a file to save. */
    open(document: ClaimDocument, tab: T | null): void {
      if (!active) return void tab?.close();
      const controller = new AbortController();
      pending.add(controller);
      void fetchFile(document, tab === null, controller.signal).then((blob) => {
        pending.delete(controller);
        if (controller.signal.aborted || !active) return void tab?.close();
        const close = () => void tab?.close();
        if (blob === undefined) {
          close();
          return deliverOrHold(() => fail(document), () => undefined);
        }
        deliverOrHold(() => show(blob, document, tab), close);
      });
    },
  };
}

/** Images open in a new tab; PDFs, which the API did not clean, are only ever saved. */
export const opensInBrowser = (document: Pick<ClaimDocument, "contentType">) => document.contentType === "image/webp";

/** The name a saved file gets: the shown name with the extension of the type it is kept as. */
export function savedName(document: Pick<ClaimDocument, "fileName" | "contentType">): string {
  const extension = document.contentType === "application/pdf" ? "pdf" : document.contentType === "image/webp" ? "webp" : "";
  const base = document.fileName.replace(/\.[^.\s]{1,10}$/, "") || "document";
  return extension === "" ? document.fileName : `${base}.${extension}`;
}

/** A size such as "820 KB" or "4.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The kind of a document in plain words. */
export const kindOf = (contentType: string) => (contentType === "application/pdf" ? "PDF" : contentType.startsWith("image/") ? "Image" : "File");

/** The day of an upload, as in the rest of the claim. */
export const uploadedOn = (createdAt: string) => createdAt.slice(0, 10);
