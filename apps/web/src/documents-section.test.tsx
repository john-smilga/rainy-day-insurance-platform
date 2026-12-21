import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { confirmsUpload, DocumentTable, DocumentsView, DOCUMENTS_NOT_AVAILABLE, FILES_NOT_AVAILABLE, UploadArea, UploadForm, UPLOADS_NOT_AVAILABLE, uploadMessage, withUploaded } from "./documents-section";
import { type ClaimDocument, type DocumentList, UPLOAD_FAILED } from "./documents";

const QUOTE: ClaimDocument = {
  id: "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4",
  claimId: 7,
  fileName: "Made-up quote.pdf",
  contentType: "application/pdf",
  sizeBytes: 84_000,
  createdAt: "2026-12-01T10:00:00.000Z",
};
const ROOF: ClaimDocument = { ...QUOTE, id: "1c9f2d3e-4e5b-4c6d-9e7f-8091a2b3c4d5", fileName: "made-up-roof.jpg", contentType: "image/webp" };

const draw = (list: Parameters<typeof DocumentTable>[0]["list"]) => renderToStaticMarkup(<DocumentTable list={list} onOpen={() => undefined} />);

describe("the documents of a claim", () => {
  it("shows each with its name, type, size and day, and a way to open or save it", () => {
    const html = draw({ kind: "loaded", documents: [ROOF, QUOTE], uploads: true });
    for (const text of ["made-up-roof.jpg", "Made-up quote.pdf", "Image", "PDF", "82 KB", "2026-12-01", "Open", "Download"]) expect(html).toContain(text);
  });

  it("disables opening and saving, and says why, where the API has no store", () => {
    const without = draw({ kind: "loaded", documents: [ROOF, QUOTE], uploads: false });
    expect(without).toContain(FILES_NOT_AVAILABLE);
    expect(without.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
    const withStore = draw({ kind: "loaded", documents: [ROOF, QUOTE], uploads: true });
    expect(withStore).not.toContain(FILES_NOT_AVAILABLE);
    expect(withStore).not.toMatch(/<button[^>]*disabled=""/);
  });

  it.each([
    ["loading", "Loading…"],
    [{ kind: "loaded", documents: [], uploads: true }, "No documents yet."],
    [{ kind: "not-available" }, DOCUMENTS_NOT_AVAILABLE],
    [{ kind: "failed" }, "cannot be loaded right now"],
    [{ kind: "signed-out" }, "Sign in again"],
  ] as [DocumentList | "loading", string][])("says what stands in their place for %j", (list, text) => {
    expect(draw(list)).toContain(text);
  });
});

describe("the upload", () => {
  it("tells the page only of an upload the API confirmed", () => {
    expect(confirmsUpload({ kind: "uploaded", document: QUOTE })).toBe(true);
    for (const result of [{ kind: "refused", message: "Too large." }, { kind: "unconfirmed" }, { kind: "signed-out" }, { kind: "not-available" }] as const) {
      expect(confirmsUpload(result)).toBe(false);
    }
  });

  it("takes PDFs and images, and shows the API's message by the input", () => {
    const html = renderToStaticMarkup(<UploadForm sending={false} error="Choose a file of up to 10 MB." onSubmit={() => undefined} />);
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"');
    expect(html).toContain("Choose a file of up to 10 MB.");
  });

  it("is offered only where the API takes files, and says so where it does not", () => {
    const area = (list: DocumentList | "loading") => renderToStaticMarkup(<UploadArea list={list} sending={false} error={undefined} onSubmit={() => undefined} />);
    const taking = area({ kind: "loaded", documents: [], uploads: true });
    const notTaking = area({ kind: "loaded", documents: [QUOTE], uploads: false });
    expect([taking.includes('type="file"'), taking.includes(UPLOADS_NOT_AVAILABLE)]).toEqual([true, false]);
    expect([notTaking.includes('type="file"'), notTaking.includes(UPLOADS_NOT_AVAILABLE)]).toEqual([false, true]);
    expect([area("loading"), area({ kind: "not-available" }), area({ kind: "failed" })]).toEqual(["", "", ""]);
  });

  it("cannot be sent twice at once", () => {
    expect(renderToStaticMarkup(<UploadForm sending error={undefined} onSubmit={() => undefined} />)).toContain("Uploading…");
  });

  it("puts a new document first, and follows the session and the API", () => {
    const list: DocumentList = { kind: "loaded", documents: [QUOTE], uploads: true };
    expect(withUploaded(list, { kind: "uploaded", document: ROOF })).toEqual({ kind: "loaded", documents: [ROOF, QUOTE], uploads: true });
    expect(withUploaded(list, { kind: "refused", message: "No." })).toBe(list);
    expect(withUploaded(list, { kind: "signed-out" })).toEqual({ kind: "signed-out" });
    expect(withUploaded(list, { kind: "not-available" })).toEqual({ kind: "not-available" });
  });

  it("shows a refusal as the API said it, and an unconfirmed upload as one that may have arrived", () => {
    expect(uploadMessage({ kind: "refused", message: "Choose a PDF, JPEG or PNG file." })).toBe("Choose a PDF, JPEG or PNG file.");
    expect(uploadMessage({ kind: "unconfirmed" })).toBe(UPLOAD_FAILED);
    expect(uploadMessage({ kind: "uploaded", document: QUOTE })).toBeUndefined();
  });
});

describe("the documents section for a role", () => {
  const view = (canUpload: boolean, uploads = true) =>
    renderToStaticMarkup(
      <DocumentsView
        list={{ kind: "loaded", documents: [QUOTE], uploads }}
        canUpload={canUpload}
        openError={undefined}
        onOpen={() => undefined}
        sending={false}
        error={undefined}
        onSubmit={() => undefined}
      />,
    );

  it("shows the upload form only with documents.upload", () => {
    expect(view(true)).toContain('type="file"');
    expect(view(false)).not.toContain('type="file"');
  });

  it("still lists the documents without it, and leaves out the line about uploads too", () => {
    const html = view(false, false);
    expect(html).toContain("Made-up quote.pdf");
    expect(html).not.toContain(UPLOADS_NOT_AVAILABLE);
    expect(view(true, false)).toContain(UPLOADS_NOT_AVAILABLE);
  });
});
