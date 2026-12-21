import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { runsOnAws } from "../database-config.js";
import { log } from "../log.js";

/** A failure of the store of the files, apart from the database, so it is logged and counted as its own kind. */
export class StorageFailed extends Error {
  constructor(cause: unknown) {
    super("The store of the documents failed.", { cause });
    this.name = "StorageFailed";
  }
}

/** Runs work against the store, and marks its failure as one of the store. */
export async function inStorage<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new StorageFailed(error);
  }
}

/** Where the files of the documents are kept: a private bucket on AWS, a folder on a computer. */
export type FileStore = {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  /** The file as a stream, or nothing when there is no file under this key. */
  open(key: string): Promise<Readable | undefined>;
  remove(key: string): Promise<void>;
};

/** The only keys a store accepts, so no key can ever lead outside the folder of the documents. */
const KEY = /^organisations\/[1-9]\d{0,9}\/claims\/[1-9]\d{0,9}\/documents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function checkKey(key: string): string {
  if (!KEY.test(key)) throw new Error("This is not the key of a document.");
  return key;
}

/** The key of a document's file. Every part comes from the database or the API, never from the request as it is. */
export const documentKey = (tenantId: number, claimId: number, documentId: string): string =>
  checkKey(`organisations/${tenantId}/claims/${claimId}/documents/${documentId}`);

/** Not in git. In the image it is /app/.documents, which is read-only unless a writable folder is mounted there. */
export const LOCAL_FOLDER = fileURLToPath(new URL("../../.documents", import.meta.url));

const isMissing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

export function createDiskStore(folder: string): FileStore {
  const pathOf = (key: string) => join(folder, checkKey(key));
  return {
    async put(key, bytes) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: "wx" });
    },
    async open(key) {
      try {
        return (await open(pathOf(key))).createReadStream();
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },
    async remove(key) {
      await rm(pathOf(key), { force: true });
    },
  };
}

export function createS3Store(bucket: string, client: S3Client): FileStore {
  return {
    async put(key, bytes, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: checkKey(key), Body: bytes, ContentType: contentType, ContentLength: bytes.length }));
    },
    async open(key) {
      try {
        const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: checkKey(key) }));
        if (!(Body instanceof Readable)) throw new Error("S3 sent no stream.");
        return Body;
      } catch (error) {
        // Without the right to list the bucket, S3 answers a missing object with AccessDenied rather than NoSuchKey.
        // Other refusals, such as a bad signature or key, stay storage errors.
        const missing = error instanceof NoSuchKey || (error instanceof S3ServiceException && error.name === "AccessDenied");
        if (!missing) throw error;
        // Only the id of the document, never the rest of the key.
        log.warn({ event: "document_file_missing", code: error.name, documentId: key.split("/").at(-1) }, "a document has no file");
        return undefined;
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: checkKey(key) }));
    },
  };
}

/** Where the files go: the bucket on AWS, the local folder elsewhere, or nowhere, as on AWS without a bucket. */
export type FileStoreChoice = { kind: "bucket"; bucket: string } | { kind: "folder"; folder: string } | { kind: "none" };

// The rules of S3 for the name of a bucket, without dots.
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** Read once at the start. An error names the variable and never shows the value. */
export function chooseFileStore(env: Record<string, string | undefined>): FileStoreChoice {
  const bucket = env.DOCUMENTS_BUCKET;
  if (!runsOnAws(env)) {
    if (bucket !== undefined) throw new Error("DOCUMENTS_BUCKET is only for the API on AWS.");
    return { kind: "folder", folder: LOCAL_FOLDER };
  }
  if (bucket === undefined) return { kind: "none" };
  if (!BUCKET.test(bucket)) throw new Error("DOCUMENTS_BUCKET is not valid.");
  return { kind: "bucket", bucket };
}

export function fileStoreFor(choice: FileStoreChoice): FileStore | undefined {
  if (choice.kind === "none") return undefined;
  if (choice.kind === "folder") return createDiskStore(choice.folder);
  const client = new S3Client({
    region: "us-east-1",
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 2_000, requestTimeout: 15_000, throwOnRequestTimeout: true },
  });
  return createS3Store(choice.bucket, client);
}
