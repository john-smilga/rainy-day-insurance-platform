import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkFile,
  type ClaimDocument,
  createDocumentOpener,
  fetchDocument,
  fileSize,
  isDocument,
  kindOf,
  loadDocuments,
  opensInBrowser,
  savedName,
  SIZE_LIMIT,
  uploadDocument,
} from "./documents";

const QUOTE: ClaimDocument = {
  id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4",
  claimId: 7,
  fileName: "Made-up quote.pdf",
  contentType: "application/pdf",
  sizeBytes: 84_000,
  createdAt: "2026-12-01T10:00:00.000Z",
};
const ROOF: ClaimDocument = { ...QUOTE, id: "1c9f2d3e-4e5b-4c6d-9e7f-8091a2b3c4d5", fileName: "made-up-roof.jpg", contentType: "image/webp" };

function answering(response: Response) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => response);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("the list of documents", () => {
  it("loads the claim's documents", async () => {
    const fetch = answering(Response.json({ data: [ROOF, QUOTE] }));
    expect(await loadDocuments(2, 7, new AbortController().signal)).toEqual({ kind: "loaded", documents: [ROOF, QUOTE], uploads: true });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/documents");
  });

  it("knows when the API has nowhere to keep a new file", async () => {
    answering(Response.json({ data: [QUOTE], uploads: false }));
    expect(await loadDocuments(2, 7, new AbortController().signal)).toEqual({ kind: "loaded", documents: [QUOTE], uploads: false });
  });

  it.each([
    [new Response(null, { status: 401 }), "signed-out"],
    // An older API, without documents, answers every unknown address with its own 404.
    [Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 }), "not-available"],
    [Response.json({ data: [{ id: 1 }] }), "failed"],
    [new Response(null, { status: 503 }), "failed"],
  ])("tells %#", async (response, kind) => {
    answering(response);
    expect((await loadDocuments(2, 7, new AbortController().signal)).kind).toBe(kind);
  });
});

describe("an upload", () => {
  const file = new File(["%PDF-1.7 made up"], "Made-up quote.pdf", { type: "application/pdf" });

  it("sends the file as a form, and gives the stored document", async () => {
    const fetch = answering(Response.json(QUOTE, { status: 201 }));
    expect(await uploadDocument(2, 7, file)).toEqual({ kind: "uploaded", document: QUOTE });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect([url, init?.method]).toEqual(["/api/v1/organisations/2/claims/7/documents", "POST"]);
    const body = init?.body;
    expect(body instanceof FormData && body.get("file") instanceof File).toBe(true);
  });

  it.each([
    [Response.json({ error: { code: "file_too_large", message: "Choose a file of up to 10 MB." } }, { status: 413 }), { kind: "refused", message: "Choose a file of up to 10 MB." }],
    [Response.json({ error: { code: "unsupported_file", message: "Choose a PDF, JPEG or PNG file." } }, { status: 415 }), { kind: "refused", message: "Choose a PDF, JPEG or PNG file." }],
    [Response.json({ error: { code: "busy", message: "Another file is being uploaded." } }, { status: 429 }), { kind: "refused", message: "Another file is being uploaded." }],
    [Response.json({ error: { code: "bad_request", message: "Send one file in the field named file." } }, { status: 400 }), { kind: "refused", message: "Send one file in the field named file." }],
    [Response.json({ error: { code: "csrf_failed", message: "No token." } }, { status: 403 }), { kind: "refused", message: "No token." }],
    [Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404 }), { kind: "not-available" }],
    [new Response(null, { status: 401 }), { kind: "signed-out" }],
    // The file may be stored all the same, so the person checks the list first.
    [Response.json({ error: { code: "unavailable", message: "Not now." } }, { status: 503 }), { kind: "unconfirmed" }],
    [Response.json({ error: { code: "failed", message: "Something went wrong." } }, { status: 500 }), { kind: "unconfirmed" }],
    [new Response("gateway", { status: 502 }), { kind: "unconfirmed" }],
    [new Response("gateway", { status: 504 }), { kind: "unconfirmed" }],
    [Response.json({ id: "made-up" }, { status: 201 }), { kind: "unconfirmed" }],
  ] as [Response, unknown][])("shows the API's answer %#", async (response, result) => {
    answering(response);
    expect(await uploadDocument(2, 7, file)).toEqual(result);
  });

  it("is unconfirmed when no answer comes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("made up"))));
    expect(await uploadDocument(2, 7, file)).toEqual({ kind: "unconfirmed" });
  });

  it("checks the size before sending", () => {
    expect(checkFile({ size: 0 })).toMatch(/empty/);
    expect(checkFile({ size: SIZE_LIMIT + 1 })).toMatch(/10 MB/);
    expect(checkFile({ size: SIZE_LIMIT })).toBeUndefined();
  });
});

describe("opening a document", () => {
  it("fetches the file through the API, asking for a download only when told", async () => {
    const fetch = answering(new Response(new Blob(["made up"], { type: "image/webp" })));
    const blob = await fetchDocument(2, 7, ROOF, false, new AbortController().signal);
    expect(blob?.type).toBe("image/webp");
    await fetchDocument(2, 7, QUOTE, true, new AbortController().signal);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `/api/v1/organisations/2/claims/7/documents/${ROOF.id}/content`,
      `/api/v1/organisations/2/claims/7/documents/${QUOTE.id}/content?download=1`,
    ]);
  });

  it("takes a file only of the type the document was stored as", async () => {
    const answer = (body: string, type: string) => answering(new Response(body, { headers: { "content-type": type } }));
    answer("%PDF-1.7 made up", "application/pdf");
    expect((await fetchDocument(2, 7, QUOTE, true, new AbortController().signal))?.type).toBe("application/pdf");
    answer("made up", "image/webp; charset=binary");
    expect((await fetchDocument(2, 7, ROOF, false, new AbortController().signal))?.type).toBe("image/webp");
    for (const [document, type] of [
      [ROOF, "text/html; charset=utf-8"],
      [QUOTE, "image/webp"],
      [ROOF, "application/pdf"],
      [QUOTE, "application/octet-stream"],
    ] as const) {
      answer("<script>made up</script>", type);
      expect(await fetchDocument(2, 7, document, false, new AbortController().signal)).toBeUndefined();
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response("made up")));
    expect(await fetchDocument(2, 7, QUOTE, true, new AbortController().signal)).toBeUndefined();
  });

  it("gives nothing when the file cannot be fetched", async () => {
    answering(new Response(null, { status: 404 }));
    expect(await fetchDocument(2, 7, QUOTE, true, new AbortController().signal)).toBeUndefined();
  });

  it("gives nothing once the section that asked is gone", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      return new Response(new Blob(["made up"]));
    }));
    const controller = new AbortController();
    controller.abort();
    expect(await fetchDocument(2, 7, QUOTE, true, controller.signal)).toBeUndefined();
  });

  it("opens images and saves PDFs, under the name of the stored type", () => {
    expect([opensInBrowser(ROOF), opensInBrowser(QUOTE)]).toEqual([true, false]);
    expect([savedName(ROOF), savedName(QUOTE)]).toEqual(["made-up-roof.webp", "Made-up quote.pdf"]);
  });
});

describe("the details shown", () => {
  it("knows a document", () => {
    expect([isDocument(QUOTE), isDocument({ ...QUOTE, sizeBytes: "84" }), isDocument({ ...QUOTE, contentType: "text/html" }), isDocument(null)]).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("writes sizes and kinds plainly", () => {
    expect([fileSize(512), fileSize(84_000), fileSize(4_404_019)]).toEqual(["512 B", "82 KB", "4.2 MB"]);
    expect([kindOf("application/pdf"), kindOf("image/webp")]).toEqual(["PDF", "Image"]);
  });
});

describe("the opener of documents", () => {
  /** A file that arrives when the test says so, and a record of what happened. */
  function setup({ comes = true } = {}) {
    const blob = comes ? new Blob(["made up"]) : undefined;
    let arrive: () => void = () => undefined;
    const signals: AbortSignal[] = [];
    const shown: string[] = [];
    const failed: string[] = [];
    const opener = createDocumentOpener<{ close: () => void }>(
      (_document, _download, signal) => {
        signals.push(signal);
        return new Promise((resolve) => (arrive = () => resolve(signal.aborted ? undefined : blob)));
      },
      (_blob, document, tab) => void shown.push(`${document.fileName} ${tab === null ? "saved" : "in tab"}`),
      (document) => void failed.push(document.fileName),
    );
    const tab = { close: vi.fn() };
    return { opener, tab, signals, shown, failed, arrive: () => arrive() };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("shows an image in its tab, and saves a PDF", async () => {
    const { opener, tab, shown, arrive } = setup();
    opener.start();
    opener.open(ROOF, tab);
    arrive();
    await settle();
    opener.open(QUOTE, null);
    arrive();
    await settle();
    expect(shown).toEqual(["made-up-roof.jpg in tab", "Made-up quote.pdf saved"]);
    expect(tab.close).not.toHaveBeenCalled();
  });

  it("closes the blank tab of a file that does not come, and says so", async () => {
    const { opener, tab, failed, arrive } = setup({ comes: false });
    opener.start();
    opener.open(ROOF, tab);
    arrive();
    await settle();
    expect([tab.close.mock.calls.length, failed]).toEqual([1, ["made-up-roof.jpg"]]);
  });

  it("cancels what is on its way when the section goes, drops the late file and closes its tab", async () => {
    const { opener, tab, signals, shown, failed, arrive } = setup();
    opener.start();
    opener.open(ROOF, tab);
    opener.stop();
    expect(signals[0]?.aborted).toBe(true);
    arrive();
    await settle();
    expect([shown, failed, tab.close.mock.calls.length]).toEqual([[], [], 1]);
  });

  it("holds what arrives while the session is checked again, and opens it once the same person is confirmed", async () => {
    const { opener, tab, shown, arrive } = setup();
    opener.start();
    opener.open(ROOF, tab);
    opener.hold();
    arrive();
    await settle();
    expect(shown).toEqual([]);
    opener.release();
    expect([shown, tab.close.mock.calls.length]).toEqual([["made-up-roof.jpg in tab"], 0]);
  });

  it("drops what it holds, and closes its tab, when another person or organisation takes over", async () => {
    const { opener, tab, shown, failed, arrive } = setup();
    opener.start();
    opener.open(ROOF, tab);
    opener.hold();
    arrive();
    await settle();
    opener.stop();
    opener.release();
    expect([shown, failed, tab.close.mock.calls.length]).toEqual([[], [], 1]);
  });

  it("holds a failure as well, and says so only after the check", async () => {
    const { opener, tab, failed, arrive } = setup({ comes: false });
    opener.start();
    opener.open(ROOF, tab);
    opener.hold();
    arrive();
    await settle();
    expect([failed, tab.close.mock.calls.length]).toEqual([[], 1]);
    opener.release();
    expect(failed).toEqual(["made-up-roof.jpg"]);
  });

  it("opens nothing once stopped, and closes the tab at once", () => {
    const { opener, tab, signals } = setup();
    opener.start();
    opener.stop();
    opener.open(ROOF, tab);
    expect([signals.length, tab.close.mock.calls.length]).toEqual([0, 1]);
  });
});
