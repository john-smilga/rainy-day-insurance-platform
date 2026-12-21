import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import sharp from "sharp";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";
import { createAttemptLimiter } from "./auth/attempts.js";
import { createLocalCognito, LOCAL_PASSWORD } from "./auth/local-cognito.js";
import { createAuthRoutes } from "./auth/routes.js";
import { createTokenChecks } from "./auth/token-checks.js";
import type { Claim, ClaimStore } from "./claims.js";
import { type ClaimDocument, createUploadGate, type DocumentStore } from "./documents/documents.js";
import type { FileStore } from "./documents/file-store.js";
import { SIZE_LIMIT } from "./documents/upload.js";
import { currentRequestId } from "./log.js";
import type { FindOrganisation, Membership } from "./organisations.js";

/** Jordan (manager) and Quinn (admin) are in organisation 1, which has claim 4. Riley is in organisation 2. */
const MEMBERS: Record<string, Membership> = {
  "jordan@example.com": { id: 1, name: "Umbrella & Sons", role: "manager", personId: 1 },
  "quinn@example.com": { id: 1, name: "Umbrella & Sons", role: "admin", personId: 5 },
  "riley@example.com": { id: 2, name: "Puddle Mutual", role: "manager", personId: 2 },
};
const findOrganisation: FindOrganisation = async (email) => MEMBERS[email];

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

const PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
const PATH = "/api/v1/organisations/1/claims/4/documents";

function appWith({ files, noted = [] }: { files: FileStore | undefined; noted?: (string | undefined)[] } = { files: memoryFiles() }) {
  const rows: (ClaimDocument & { tenantId: number })[] = [];
  const store: DocumentStore = {
    list: async (tenant, claim) => rows.filter((row) => row.tenantId === tenant && row.claimId === claim),
    find: async (tenant, claim, id) => rows.find((row) => row.tenantId === tenant && row.claimId === claim && row.id === id),
    add: async ({ uploaderEmail: _email, ...document }) => {
      noted.push(currentRequestId());
      const row = { ...document, createdAt: "2026-12-01T10:00:00.000Z" };
      rows.push(row);
      return row;
    },
  };
  const local = createLocalCognito({});
  const auth = createAuthRoutes({
    provider: local.provider,
    checks: createTokenChecks(local.pool, local.keys),
    secureCookies: false,
    perEmail: createAttemptLimiter({ limit: 5, windowMs: 60_000 }),
    findOrganisation,
  });
  const empty = async () => ({ companies: [], latestClaims: [] });
  return createApp({
    checkDatabase: async () => true,
    loadOverview: empty,
    auth,
    organisations: { find: findOrganisation, loadOverview: empty },
    claims,
    documents: { store, files, gate: createUploadGate() },
  });
}

function memoryFiles(): FileStore {
  const kept = new Map<string, Buffer>();
  return {
    put: async (key, bytes) => void kept.set(key, bytes),
    open: async (key) => {
      const bytes = kept.get(key);
      return bytes && Readable.from([bytes]);
    },
    remove: async (key) => void kept.delete(key),
  };
}

async function signIn(app: ReturnType<typeof appWith>, email = "jordan@example.com") {
  const res = await request(app).post("/api/v1/auth/sign-in").send({ email, password: LOCAL_PASSWORD });
  const header: unknown = res.headers["set-cookie"];
  const pairs = (Array.isArray(header) ? header.map(String) : []).map((line) => line.split(";")[0] ?? "");
  const csrf = pairs.find((pair) => pair.startsWith("rainy_day_csrf="))?.slice("rainy_day_csrf=".length) ?? "";
  return { cookie: pairs.join("; "), csrf };
}

const codeOf = (body: unknown) => (body as { error?: { code?: string } }).error?.code;

let lines: string[] = [];
beforeEach(() => {
  lines = [];
  vi.spyOn(process.stdout, "write").mockImplementation((line) => {
    lines.push(String(line));
    return true;
  });
});

/** The events of the log lines written so far. */
const events = () => lines.map((line) => (JSON.parse(line) as { event?: string }).event);
afterEach(() => vi.restoreAllMocks());

describe("the document routes", () => {
  it.each([PATH, `${PATH}/0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4/content`])("answer 401 at %s without a sign-in, never kept", async (path) => {
    const res = await request(appWith()).get(path);
    expect([res.status, res.headers["cache-control"], codeOf(res.body)]).toEqual([401, "no-store", "not_signed_in"]);
  });

  it("refuse an upload without the CSRF token", async () => {
    const app = appWith();
    const { cookie } = await signIn(app);
    const res = await request(app).post(PATH).set("Cookie", cookie).attach("file", PDF, "made-up.pdf");
    expect([res.status, codeOf(res.body)]).toEqual([403, "csrf_failed"]);
  });

  it("take a photo, list it and send it back as a cleaned WebP", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const photo = await sharp({ create: { width: 12, height: 6, channels: 3, background: "#336699" } })
      .jpeg()
      .withExif({ IFD0: { Make: "Made Up Camera" } })
      .toBuffer();
    const uploaded = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", photo, { filename: "made-up-roof.jpg", contentType: "application/pdf" });
    expect([uploaded.status, uploaded.body]).toEqual([201, expect.objectContaining({ claimId: 4, fileName: "made-up-roof.jpg", contentType: "image/webp" })]);

    const list = await request(app).get(PATH).set("Cookie", cookie);
    expect([list.status, list.headers["cache-control"], list.body.data]).toEqual([200, "no-store", [uploaded.body]]);

    const content = await request(app).get(`${PATH}/${uploaded.body.id}/content`).set("Cookie", cookie).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(content.status).toBe(200);
    expect(content.headers).toMatchObject({
      "content-type": "image/webp",
      "content-disposition": `inline; filename="made-up-roof.webp"; filename*=UTF-8''made-up-roof.webp`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      "cache-control": "private, no-store",
    });
    const body: unknown = content.body;
    if (!Buffer.isBuffer(body)) throw new Error("No file came back.");
    const metadata = await sharp(body).metadata();
    expect(metadata).toMatchObject({ format: "webp", width: 12, height: 6 });
    expect(metadata.exif).toBeUndefined();

    const saved = await request(app).get(`${PATH}/${uploaded.body.id}/content?download=1`).set("Cookie", cookie);
    expect(saved.headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("keep the documents from another organisation", async () => {
    const app = appWith();
    const jordan = await signIn(app);
    const riley = await signIn(app, "riley@example.com");
    const uploaded = await request(app).post(PATH).set("Cookie", jordan.cookie).set("X-CSRF-Token", jordan.csrf).attach("file", PDF, "made-up.pdf");
    for (const path of [PATH, `${PATH}/${uploaded.body.id}/content`, "/api/v1/organisations/2/claims/4/documents"]) {
      const res = await request(app).get(path).set("Cookie", riley.cookie);
      expect([res.status, codeOf(res.body)]).toEqual([404, "not_found"]);
    }
    const sent = await request(app).post(PATH).set("Cookie", riley.cookie).set("X-CSRF-Token", riley.csrf).attach("file", PDF, "made-up.pdf");
    expect(sent.status).toBe(404);
  });

  it.each([
    ["a file over 10 MB", () => Buffer.concat([PDF, Buffer.alloc(SIZE_LIMIT)]), 413, "file_too_large"],
    ["a text file named like a PDF", () => Buffer.from("Made-up notes"), 415, "unsupported_file"],
  ])("refuse %s", async (_name, make, status, code) => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", make(), "made-up.pdf");
    expect([res.status, codeOf(res.body)]).toEqual([status, code]);
  });

  it("refuse an upload by an admin with 403 not_permitted, without reading the file, and still list for them", async () => {
    const files = memoryFiles();
    const put = vi.spyOn(files, "put");
    const app = appWith({ files });
    const quinn = await signIn(app, "quinn@example.com");
    // A text file that reading would refuse with 415, so the 403 shows it was never read.
    const res = await request(app).post(PATH).set("Cookie", quinn.cookie).set("X-CSRF-Token", quinn.csrf).attach("file", Buffer.from("Made-up notes"), "made-up.pdf");
    expect([res.status, res.body]).toEqual([403, { error: { code: "not_permitted", message: "Your role does not allow this." } }]);
    expect(put).not.toHaveBeenCalled();
    const list = await request(app).get(PATH).set("Cookie", quinn.cookie);
    expect([list.status, list.body.data]).toEqual([200, []]);
  });

  it("refuse a form without a file, or with another field", async () => {
    const app = appWith();
    const { cookie, csrf } = await signIn(app);
    const empty = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).field("note", "made up");
    const elsewhere = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("other", PDF, "made-up.pdf");
    expect([empty.status, codeOf(empty.body), elsewhere.status]).toEqual([400, "bad_request", 400]);
  });

  it("answer 503 to an upload without a store", async () => {
    const app = appWith({ files: undefined });
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    expect([res.status, codeOf(res.body)]).toEqual([503, "unavailable"]);
  });

  it("log a failing store as the store's error, never the database's", async () => {
    const failing: FileStore = {
      put: async () => {
        throw Object.assign(new Error("made up"), { code: "ENOSPC" });
      },
      open: async () => {
        throw Object.assign(new Error("made up"), { code: "EIO" });
      },
      remove: async () => undefined,
    };
    const app = appWith({ files: failing });
    const { cookie, csrf } = await signIn(app);
    const sent = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    expect([sent.status, codeOf(sent.body)]).toEqual([503, "unavailable"]);
    expect(events()).toContain("document_storage_error");
    expect(events()).not.toContain("database_error");
  });

  it("log a file that breaks while it is sent as the store's error", async () => {
    const files = memoryFiles();
    const app = appWith({ files });
    const { cookie, csrf } = await signIn(app);
    const uploaded = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    files.open = async () =>
      new Readable({
        read() {
          this.destroy(Object.assign(new Error("made up"), { code: "EIO" }));
        },
      });
    await request(app).get(`${PATH}/${uploaded.body.id}/content`).set("Cookie", cookie).catch(() => undefined);
    await vi.waitFor(() => expect(events()).toContain("document_storage_error"));
    expect(events()).not.toContain("database_error");
  });

  it("log a store stream that resets mid-download as the store's error while the client stays connected", async () => {
    const files = memoryFiles();
    const app = appWith({ files });
    const { cookie, csrf } = await signIn(app);
    const uploaded = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    files.open = async () => {
      let sent = false;
      return new Readable({
        read() {
          if (sent) return void this.destroy(Object.assign(new Error("made up"), { code: "ECONNRESET" }));
          sent = true;
          this.push(Buffer.from("%PDF-1.7 made up"));
        },
      });
    };
    await request(app).get(`${PATH}/${uploaded.body.id}/content`).set("Cookie", cookie).catch(() => undefined);
    await vi.waitFor(() => expect(events()).toContain("document_storage_error"));
    expect(events()).not.toContain("document_download_aborted");
    expect(events()).not.toContain("database_error");
  });

  it("log a download the client cancels as aborted, never as an error", async () => {
    const files = memoryFiles();
    const app = appWith({ files });
    const { cookie, csrf } = await signIn(app);
    const uploaded = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    // A file that sends its first bytes and then waits, as a large one on a slow line.
    files.open = async () => {
      let sent = false;
      return new Readable({
        read() {
          if (!sent) this.push(Buffer.from("%PDF-1.7 made up"));
          sent = true;
        },
      });
    };
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      await new Promise<void>((resolve) => {
        const asked = httpRequest({ port, host: "127.0.0.1", path: `${PATH}/${uploaded.body.id}/content`, headers: { cookie } }, (response) => {
          response.once("data", () => {
            asked.destroy();
            resolve();
          });
        });
        asked.on("error", () => undefined);
        asked.end();
      });
      await vi.waitFor(() => expect(events()).toContain("document_download_aborted"));
      expect(events()).not.toContain("database_error");
      expect(events()).not.toContain("document_storage_error");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe("the request an upload belongs to", () => {
  it("is the id the answer sends back, after the multipart body was read", async () => {
    const noted: (string | undefined)[] = [];
    const app = appWith({ files: memoryFiles(), noted });
    const { cookie, csrf } = await signIn(app);
    const res = await request(app).post(PATH).set("Cookie", cookie).set("X-CSRF-Token", csrf).attach("file", PDF, "made-up.pdf");
    expect(res.status).toBe(201);
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(noted).toEqual([res.headers["x-request-id"]]);
  });
});
