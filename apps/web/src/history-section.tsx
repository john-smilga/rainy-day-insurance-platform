import { useEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Subheading } from "./components/heading";
import { Strong, Text } from "./components/text";
import {
  arrivedHistory,
  createHistoryDownloader,
  describeEntry,
  downloadHistory,
  downloadMessage,
  exactTime,
  finishOlder,
  historyWanted,
  historyFileName,
  type HistoryState,
  type HistoryView,
  loadHistory,
  nameOf,
  relativeTime,
  shownHistory,
  startOlder,
} from "./history";

export const HISTORY_NOT_AVAILABLE = "History is not available yet.";

/** The history of a claim, or what stands in its place. Without state, so a test can draw it. */
export function HistoryList({ view, onOlder, onRetry }: { view: HistoryView; onOlder: () => void; onRetry: () => void }) {
  if (view === "loading") return <Text className="mt-4">Loading…</Text>;
  if (view.kind === "signed-out") return <Text className="mt-4">Sign in again to see the history.</Text>;
  if (view.kind === "not-available") return <Text className="mt-4">{HISTORY_NOT_AVAILABLE}</Text>;
  if (view.kind === "failed") {
    return (
      <>
        <Text className="mt-4">The history cannot be loaded right now.</Text>
        <Button outline className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  }
  if (view.entries.length === 0) return <Text className="mt-4">No history yet.</Text>;
  const name = nameOf(view);
  return (
    <>
      <ol className="mt-4 divide-y divide-zinc-950/5 dark:divide-white/5">
        {view.entries.map(({ entry, at }) => {
          const { text, detail } = describeEntry(entry, name);
          return (
            <li key={entry.id} className="py-3">
              <Text>
                <Strong className="wrap-anywhere">{text}</Strong>
              </Text>
              {detail !== undefined && <Text className="whitespace-pre-wrap wrap-anywhere">{detail}</Text>}
              <Text>
                <time dateTime={entry.occurredAt}>
                  {relativeTime(entry.occurredAt, at)} · {exactTime(entry.occurredAt)}
                </time>
              </Text>
            </li>
          );
        })}
      </ol>
      {view.nextCursor !== null && (
        <Button outline className="mt-4" disabled={view.refreshing || view.more === "loading"} onClick={onOlder}>
          {view.more === "loading" ? "Loading…" : "Show older"}
        </Button>
      )}
      {view.more === "failed" && (
        <Text role="alert" className="mt-4">
          Older entries cannot be loaded right now.
        </Text>
      )}
    </>
  );
}

/** The button that downloads the whole history, and what came of the last try. Without state. */
export function DownloadButton({ busy, message, onDownload }: { busy: boolean; message: string | undefined; onDownload: () => void }) {
  return (
    <div className="flex flex-col items-end gap-2">
      <Button outline disabled={busy} onClick={onDownload}>
        {busy ? "Downloading…" : "Download history"}
      </Button>
      {message && <Text role="alert">{message}</Text>}
    </div>
  );
}

/** Saves a file through an object URL, kept long enough for the browser to read it. */
function saveFile(blob: Blob, fileName: string): void {
  const address = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = address;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

/**
 * Downloads the whole history of one claim as a CSV file. `pending` is true while the session is checked again: a file
 * that arrives meanwhile waits until the same person and organisation are confirmed. When the section goes away, the
 * download on its way is cancelled and nothing is saved.
 */
export function HistoryDownload({
  organisationId,
  claimId,
  pending,
  save,
}: {
  organisationId: number;
  claimId: number;
  pending: boolean;
  save: (blob: Blob, fileName: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  // Belongs to this organisation and claim; the section keys it by both.
  const [downloader] = useState(() =>
    createHistoryDownloader(
      (signal) => downloadHistory(organisationId, claimId, signal),
      (blob) => {
        setBusy(false);
        save(blob, historyFileName(claimId, new Date()));
      },
      (outcome) => {
        setBusy(false);
        setMessage(downloadMessage(outcome));
      },
    ),
  );

  useEffect(() => {
    downloader.start();
    return () => downloader.stop();
  }, [downloader]);

  useEffect(() => {
    if (pending) downloader.hold();
    else downloader.release();
  }, [downloader, pending]);

  const onDownload = () => {
    setMessage(undefined);
    if (downloader.download()) setBusy(true);
  };

  return <DownloadButton busy={busy} message={message} onDownload={onDownload} />;
}

/** An API without the history has no download either. */
export const offersDownload = (view: HistoryView) => view === "loading" || view.kind !== "not-available";

/**
 * The history of one claim of the organisation. It loads its first page again each time the claim is loaded or changed,
 * which `loadedAt` tells, and after each upload confirmed on the page, which `uploads` counts; the entries shown stay
 * until the new page replaces them, older pages included.
 */
export function HistorySection({
  organisationId,
  claimId,
  loadedAt,
  pending,
  uploads = 0,
}: {
  organisationId: number;
  claimId: number;
  loadedAt: number;
  /** True while the session is checked again. */
  pending: boolean;
  uploads?: number;
}) {
  const key = `${organisationId} ${claimId}`;
  const [tries, setTries] = useState(0);
  const wanted = historyWanted(loadedAt, tries, uploads);
  const [state, setState] = useState<HistoryState>();
  // Cancels the older pages on their way when the section goes away.
  const olderLoads = useRef<AbortController>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    olderLoads.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHistory(organisationId, claimId, null, controller.signal).then((outcome) => {
      if (!controller.signal.aborted) setState((current) => arrivedHistory(current, key, wanted, outcome));
    });
    return () => controller.abort();
  }, [organisationId, claimId, key, wanted]);

  const onOlder = () => {
    const started = startOlder(state, key, wanted);
    const signal = olderLoads.current?.signal;
    if (started === undefined || signal === undefined) return;
    setState(started.state);
    void loadHistory(organisationId, claimId, started.request.cursor, signal).then((outcome) => {
      if (!signal.aborted) setState((current) => (current === undefined ? current : finishOlder(current, started.request, outcome)));
    });
  };

  const view = shownHistory(state, key, wanted);
  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <Subheading>History</Subheading>
        {offersDownload(view) && <HistoryDownload key={key} organisationId={organisationId} claimId={claimId} pending={pending} save={saveFile} />}
      </div>
      <HistoryList view={view} onOlder={onOlder} onRetry={() => setTries((count) => count + 1)} />
    </section>
  );
}
