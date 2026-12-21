import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseFileStore, createDiskStore, createS3Store, documentKey, LOCAL_FOLDER } from "./file-store.js";

const ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const KEY = documentKey(2, 41, ID);
const ON_AWS = { AWS_EXECUTION_ENV: "AWS_ECS_FARGATE" };

describe("the key of a document", () => {
  it("names the organisation, the claim and the document", () => {
    expect(KEY).toBe(`organisations/2/claims/41/documents/${ID}`);
  });

  it("is refused when a part is not what the API makes", () => {
    expect(() => documentKey(2, 41, "../../secret")).toThrow("not the key");
    expect(() => documentKey(0, 41, ID)).toThrow("not the key");
  });
});

describe("the folder on a computer", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "rainy-day-documents-"));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("keeps a file under its key, gives it back and removes it", async () => {
    const store = createDiskStore(folder);
    await store.put(KEY, Buffer.from("made-up file"), "application/pdf");
    expect(await readdir(join(folder, "organisations/2/claims/41/documents"))).toEqual([ID]);
    const opened = await store.open(KEY);
    expect(opened && (await text(opened))).toBe("made-up file");
    await store.remove(KEY);
    expect(await store.open(KEY)).toBeUndefined();
  });

  it("never writes over a file that is there", async () => {
    const store = createDiskStore(folder);
    await store.put(KEY, Buffer.from("first"), "application/pdf");
    await expect(store.put(KEY, Buffer.from("second"), "application/pdf")).rejects.toThrow();
  });

  it("refuses a key that is not one of a document", async () => {
    await expect(createDiskStore(folder).open("../outside")).rejects.toThrow("not the key");
  });
});

describe("the bucket on AWS", () => {
  const client = new S3Client({ region: "us-east-1", credentials: { accessKeyId: "made-up", secretAccessKey: "made-up" } });
  afterEach(() => vi.restoreAllMocks());

  it("puts, gets and deletes the object under the key, in its own bucket only", async () => {
    const sent: unknown[] = [];
    vi.spyOn(client, "send").mockImplementation(async (command: unknown) => {
      sent.push(command);
      return command instanceof GetObjectCommand ? { Body: Readable.from(["made-up file"]) } : {};
    });
    const store = createS3Store("made-up-bucket", client);
    await store.put(KEY, Buffer.from("made-up file"), "image/webp");
    const opened = await store.open(KEY);
    await store.remove(KEY);

    expect(opened && (await text(opened))).toBe("made-up file");
    expect(sent.map((command) => command?.constructor)).toEqual([PutObjectCommand, GetObjectCommand, DeleteObjectCommand]);
    const inputs = sent.map((command) => (command instanceof PutObjectCommand || command instanceof GetObjectCommand || command instanceof DeleteObjectCommand ? command.input : undefined));
    expect(inputs.every((input) => input?.Bucket === "made-up-bucket" && input.Key === KEY)).toBe(true);
    expect(inputs[0]).toMatchObject({ ContentType: "image/webp", ContentLength: 12 });
  });

  it.each([
    ["NoSuchKey", () => new NoSuchKey({ message: "made up", $metadata: { httpStatusCode: 404 } })],
    // What S3 answers for a missing object when the role may not list the bucket.
    ["AccessDenied", () => new S3ServiceException({ name: "AccessDenied", $fault: "client", message: "made up", $metadata: { httpStatusCode: 403 } })],
  ])("gives nothing for %s, and logs only the code and the document's id", async (code, makeError) => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw makeError();
    });
    expect(await createS3Store("made-up-bucket", client).open(KEY)).toBeUndefined();
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.event === "document_file_missing");
    expect(logged).toMatchObject({ code, documentId: ID });
    expect(lines.join()).not.toContain("organisations/");
  });

  it("passes on other errors of S3", async () => {
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw new S3ServiceException({ name: "SlowDown", $fault: "server", message: "made up", $metadata: { httpStatusCode: 503 } });
    });
    await expect(createS3Store("made-up-bucket", client).open(KEY)).rejects.toThrow("made up");
  });

  it.each(["SignatureDoesNotMatch", "InvalidAccessKeyId"])("passes on a refusal of %s as a storage error, not a missing file", async (name) => {
    vi.spyOn(client, "send").mockImplementation(async () => {
      throw new S3ServiceException({ name, $fault: "client", message: "made up refusal", $metadata: { httpStatusCode: 403 } });
    });
    await expect(createS3Store("made-up-bucket", client).open(KEY)).rejects.toThrow("made up refusal");
  });
});

describe("the choice of the store", () => {
  it("is the local folder on a computer", () => {
    expect(chooseFileStore({})).toEqual({ kind: "folder", folder: LOCAL_FOLDER });
    expect(LOCAL_FOLDER).toMatch(/[\\/]apps[\\/]api[\\/]\.documents$/);
  });

  it("is the bucket on AWS, or none without one", () => {
    expect(chooseFileStore({ ...ON_AWS, DOCUMENTS_BUCKET: "rainy-day-documents-staging-abc123" })).toEqual({ kind: "bucket", bucket: "rainy-day-documents-staging-abc123" });
    expect(chooseFileStore(ON_AWS)).toEqual({ kind: "none" });
  });

  it("stops the API at a bucket that is not valid, or one set on a computer, without showing it", () => {
    for (const env of [
      { ...ON_AWS, DOCUMENTS_BUCKET: "Made_Up" },
      { ...ON_AWS, DOCUMENTS_BUCKET: "" },
      { DOCUMENTS_BUCKET: "rainy-day-documents-staging-abc123" },
    ]) {
      const message = (() => {
        try {
          chooseFileStore(env);
        } catch (error) {
          return error instanceof Error ? error.message : "";
        }
        return "";
      })();
      expect(message).toMatch(/^DOCUMENTS_BUCKET /);
      if (env.DOCUMENTS_BUCKET !== "") expect(message).not.toContain(env.DOCUMENTS_BUCKET);
    }
  });
});
