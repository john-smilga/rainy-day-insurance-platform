import { Input as FileInput } from "@headlessui/react";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "./components/button";
import { Description as FieldHint, ErrorMessage, Field, Label } from "./components/fieldset";
import { Subheading } from "./components/heading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import {
  ACCEPTED,
  checkFile,
  type ClaimDocument,
  createDocumentOpener,
  type DocumentList,
  fetchDocument,
  fileSize,
  kindOf,
  loadDocuments,
  opensInBrowser,
  savedName,
  UPLOAD_FAILED,
  uploadDocument,
  type UploadResult,
  uploadedOn,
} from "./documents";

export const DOCUMENTS_NOT_AVAILABLE = "Documents are not available yet.";
/** Where the API has no store, as on AWS without a bucket, the files cannot be fetched either. */
export const FILES_NOT_AVAILABLE = "Files are not available right now.";

/** The documents of a claim, or what stands in their place. Without state, so a test can draw it. */
export function DocumentTable({ list, onOpen }: { list: DocumentList | "loading"; onOpen: (document: ClaimDocument) => void }) {
  if (list === "loading") return <Text className="mt-4">Loading…</Text>;
  if (list.kind === "signed-out") return <Text className="mt-4">Sign in again to see the documents.</Text>;
  if (list.kind === "not-available") return <Text className="mt-4">{DOCUMENTS_NOT_AVAILABLE}</Text>;
  if (list.kind === "failed") return <Text className="mt-4">The documents cannot be loaded right now.</Text>;
  if (list.documents.length === 0) return <Text className="mt-4">No documents yet.</Text>;
  const { uploads: filesAvailable } = list;
  return (
    <>
      {!filesAvailable && <Text className="mt-4">{FILES_NOT_AVAILABLE}</Text>}
      <Table className="mt-4">
        <TableHead>
          <TableRow>
            <TableHeader>Name</TableHeader>
            <TableHeader>Type</TableHeader>
            <TableHeader className="text-right">Size</TableHeader>
            <TableHeader>Uploaded</TableHeader>
            <TableHeader>
              <span className="sr-only">Open</span>
            </TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {list.documents.map((document) => (
            <TableRow key={document.id}>
              <TableCell>
                <div className="max-w-xs truncate" title={document.fileName}>
                  {document.fileName}
                </div>
              </TableCell>
              <TableCell>{kindOf(document.contentType)}</TableCell>
              <TableCell className="text-right tabular-nums">{fileSize(document.sizeBytes)}</TableCell>
              <TableCell className="tabular-nums">{uploadedOn(document.createdAt)}</TableCell>
              <TableCell className="text-right">
                <Button plain disabled={!filesAvailable} onClick={() => onOpen(document)}>
                  {opensInBrowser(document) ? "Open" : "Download"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

export const UPLOADS_NOT_AVAILABLE = "Uploads are not available right now.";

/** The input and its button, shown only where the API has documents. Without state. */
export function UploadForm({ sending, error, onSubmit }: { sending: boolean; error: string | undefined; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return (
    <form onSubmit={onSubmit} className="mt-6 flex max-w-xl flex-col gap-4 sm:flex-row sm:items-end" noValidate>
      <Field className="flex-1" disabled={sending}>
        <Label>Add a document</Label>
        <FieldHint>A PDF, JPEG or PNG of up to 10 MB. Photos are stored without their location and camera details.</FieldHint>
        <FileInput
          type="file"
          name="file"
          accept={ACCEPTED}
          invalid={error !== undefined}
          className="mt-3 block w-full text-sm/6 text-zinc-700 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-1.5 file:font-medium file:text-zinc-900 hover:file:bg-zinc-200 dark:text-zinc-300 dark:file:bg-white/10 dark:file:text-white"
        />
        {error && <ErrorMessage>{error}</ErrorMessage>}
      </Field>
      <Button type="submit" disabled={sending}>
        {sending ? "Uploading…" : "Upload"}
      </Button>
    </form>
  );
}

/** The upload where the list says the API takes files, else why it is missing. Nothing before the list is loaded. */
export function UploadArea({ list, ...form }: { list: DocumentList | "loading" } & Parameters<typeof UploadForm>[0]) {
  if (list === "loading" || list.kind !== "loaded") return null;
  return list.uploads ? <UploadForm {...form} /> : <Text className="mt-6">{UPLOADS_NOT_AVAILABLE}</Text>;
}

/** The list after an upload: the new document first, as the API orders them. */
export function withUploaded(list: DocumentList, result: UploadResult): DocumentList {
  if (result.kind === "uploaded" && list.kind === "loaded") return { ...list, documents: [result.document, ...list.documents] };
  if (result.kind === "signed-out") return { kind: "signed-out" };
  if (result.kind === "not-available") return { kind: "not-available" };
  return list;
}

/** Whether the API confirmed the upload: only then is the file kept, and the rest of the page told. */
export const confirmsUpload = (result: UploadResult) => result.kind === "uploaded";

/** The message under the input after an upload, if any. */
export function uploadMessage(result: UploadResult): string | undefined {
  if (result.kind === "refused") return result.message;
  if (result.kind === "unconfirmed") return UPLOAD_FAILED;
  return undefined;
}

/** Shows a fetched file: an image in the tab opened for it, anything else as a saved file. */
function showFile(blob: Blob, document: ClaimDocument, tab: Window | null): void {
  const address = URL.createObjectURL(blob);
  if (tab !== null) {
    tab.location.href = address;
  } else {
    const link = window.document.createElement("a");
    link.href = address;
    link.download = savedName(document);
    link.click();
  }
  // Long enough for the tab or the download to read it.
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

/** The documents of one claim of the organisation: the list, a way to open each, and the upload. */
/**
 * `pending` is true while the session is checked again. Files that arrive meanwhile wait, and are opened only once the
 * same person and organisation are confirmed; another person or organisation removes the section and drops them.
 */
export function DocumentsSection({
  organisationId,
  claimId,
  pending,
  canUpload,
  onUploaded,
}: {
  organisationId: number;
  claimId: number;
  pending: boolean;
  /** Whether the person's role may upload. Without it, neither the form nor the line about uploads shows. */
  canUpload: boolean;
  /** Called once the API confirmed an upload, so the rest of the page, such as the history, can show it. */
  onUploaded?: (() => void) | undefined;
}) {
  const key = `${organisationId} ${claimId}`;
  const [shown, setShown] = useState<{ key: string; list: DocumentList }>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [openError, setOpenError] = useState<string>();
  const list: DocumentList | "loading" = shown?.key === key ? shown.list : "loading";
  // Belongs to this organisation and claim; the section is drawn anew for another.
  const [opener] = useState(() =>
    createDocumentOpener<Window>(
      (document, download, signal) => fetchDocument(organisationId, claimId, document, download, signal),
      showFile,
      (document) => setOpenError(`${document.fileName} cannot be opened right now.`),
    ),
  );

  useEffect(() => {
    opener.start();
    return () => opener.stop();
  }, [opener]);

  useEffect(() => {
    if (pending) opener.hold();
    else opener.release();
  }, [opener, pending]);

  useEffect(() => {
    const controller = new AbortController();
    void loadDocuments(organisationId, claimId, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setShown({ key, list: loaded });
    });
    return () => controller.abort();
  }, [organisationId, claimId, key]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("file");
    if (!(file instanceof File) || file.name === "") return setError("Choose a file first.");
    const problem = checkFile(file);
    if (problem !== undefined) return setError(problem);
    setError(undefined);
    setSending(true);
    void uploadDocument(organisationId, claimId, file).then((result) => {
      setSending(false);
      setError(uploadMessage(result));
      setShown((current) => (current?.key === key ? { key, list: withUploaded(current.list, result) } : current));
      if (confirmsUpload(result)) {
        form.reset();
        onUploaded?.();
      }
    });
  };

  const onOpen = (document: ClaimDocument) => {
    setOpenError(undefined);
    // Opened during the click, which browsers allow; it gets the image once it has arrived.
    const tab = opensInBrowser(document) ? window.open("", "_blank") : null;
    if (tab !== null) tab.opener = null;
    opener.open(document, tab);
  };

  return <DocumentsView list={list} canUpload={canUpload} openError={openError} onOpen={onOpen} sending={sending} error={error} onSubmit={onSubmit} />;
}

/** The section as drawn: the list, and the upload only where the role may upload. Without state, so a test can draw it. */
export function DocumentsView({
  list,
  canUpload,
  openError,
  onOpen,
  ...form
}: { list: DocumentList | "loading"; canUpload: boolean; openError: string | undefined; onOpen: (document: ClaimDocument) => void } & Parameters<typeof UploadForm>[0]) {
  return (
    <section className="mt-10">
      <Subheading>Documents</Subheading>
      <DocumentTable list={list} onOpen={onOpen} />
      {openError && (
        <Text role="alert" className="mt-4">
          {openError}
        </Text>
      )}
      {canUpload && <UploadArea list={list} {...form} />}
    </section>
  );
}
