import { useEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Subheading } from "./components/heading";
import { Strong, Text } from "./components/text";
import {
  arrivedHistory,
  describeEntry,
  exactTime,
  finishOlder,
  historyWanted,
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

/**
 * The history of one claim of the organisation. It loads its first page again each time the claim is loaded or changed,
 * which `loadedAt` tells, and after each upload confirmed on the page, which `uploads` counts; the entries shown stay
 * until the new page replaces them, older pages included.
 */
export function HistorySection({ organisationId, claimId, loadedAt, uploads = 0 }: { organisationId: number; claimId: number; loadedAt: number; uploads?: number }) {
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

  return (
    <section className="mt-10">
      <Subheading>History</Subheading>
      <HistoryList view={shownHistory(state, key, wanted)} onOlder={onOlder} onRetry={() => setTries((count) => count + 1)} />
    </section>
  );
}
