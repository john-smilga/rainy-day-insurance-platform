import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type HistoryEntry, type HistoryView, UNKNOWN } from "./history";
import { DownloadButton, HISTORY_NOT_AVAILABLE, HistoryList, HistorySection, offersDownload } from "./history-section";

const AT = Date.parse("2026-12-21T14:10:00.000Z");

const FILED: HistoryEntry = {
  id: "11",
  action: "claim.filed",
  occurredAt: "2026-12-21T14:05:00.000Z",
  actor: { kind: "person", id: 3 },
  before: null,
  after: { amountCents: 12_300, reportedOn: "2026-12-21", channel: "web" },
};
const TAKEN: HistoryEntry = { ...FILED, id: "12", action: "claim.owner_changed", before: { ownerId: null }, after: { ownerId: 3 } };

const loaded = (fields: Partial<Extract<HistoryView, { kind: "loaded" }>> = {}): HistoryView => ({
  kind: "loaded",
  entries: [
    { entry: TAKEN, at: AT },
    { entry: FILED, at: AT },
  ],
  people: [{ id: 3, name: "Avery Made-up" }],
  nextCursor: null,
  refreshing: false,
  more: "idle",
  ...fields,
});

const draw = (view: HistoryView) => renderToStaticMarkup(<HistoryList view={view} onOlder={() => undefined} onRetry={() => undefined} />);

describe("the history of a claim", () => {
  it.each([
    ["loading", "Loading…"],
    [{ kind: "signed-out" }, "Sign in again to see the history."],
    [{ kind: "not-available" }, HISTORY_NOT_AVAILABLE],
    [loaded({ entries: [] }), "No history yet."],
  ] as [HistoryView, string][])("says what stands in its place for %j", (view, text) => {
    expect(draw(view)).toContain(text);
  });

  it("offers to try again when it cannot be loaded", () => {
    const html = draw({ kind: "failed" });
    for (const text of ["The history cannot be loaded right now.", "Try again"]) expect(html).toContain(text);
  });

  it("shows each change as a sentence, with its detail, how long ago and the exact moment", () => {
    const html = draw(loaded());
    for (const text of [
      "Avery Made-up took the claim.",
      "Avery Made-up filed the claim.",
      "$123.00, reported on 2026-12-21 through web.",
      "5 minutes ago",
      "21 Dec 2026, 14:05 UTC",
      '<time dateTime="2026-12-21T14:05:00.000Z">',
    ]) {
      expect(html).toContain(text);
    }
    expect(html.indexOf("took the claim")).toBeLessThan(html.indexOf("filed the claim"));
    expect(html).not.toContain("Show older");
  });

  it("never shows raw JSON or a key name, and names whom the page does not know as Unknown", () => {
    const strange: HistoryEntry = { ...TAKEN, actor: { kind: "person", id: 9 }, before: { ownerId: 8 }, after: { ownerId: { nested: 1 }, fileName: "x" } };
    const html = draw(loaded({ entries: [{ entry: strange, at: AT }] }));
    expect(html).toContain(`${UNKNOWN} changed the owner.`);
    expect(html).not.toMatch(/\{&quot;|\{"|ownerId|fileName|amountCents/);
  });

  it("shows text from the API as text, never as HTML", () => {
    const html = draw(loaded({ entries: [{ entry: { ...FILED, action: "document.uploaded", after: { fileName: "<b>made-up</b>.pdf" } }, at: AT }] }));
    expect(html).toContain("&lt;b&gt;made-up&lt;/b&gt;.pdf");
    expect(html).not.toContain("<b>");
  });

  it("offers older entries only with a cursor, and waits while the first page loads again or an older one loads", () => {
    const idle = draw(loaded({ nextCursor: "made-up" }));
    expect(idle).toContain("Show older");
    expect(idle).not.toMatch(/<button[^>]*disabled=""/);
    expect(draw(loaded({ nextCursor: "made-up", refreshing: true }))).toMatch(/<button[^>]*disabled=""[^>]*>.*Show older/);
    const loading = draw(loaded({ nextCursor: "made-up", more: "loading" }));
    expect(loading).toMatch(/<button[^>]*disabled=""/);
    expect(loading).toContain("Loading…");
    const failed = draw(loaded({ nextCursor: "made-up", more: "failed" }));
    for (const text of ["Show older", "Older entries cannot be loaded right now."]) expect(failed).toContain(text);
  });
});

describe("the download of the history", () => {
  it.each([
    ["loading", true],
    [{ kind: "signed-out" }, true],
    [{ kind: "failed" }, true],
    [loaded({ entries: [] }), true],
    [loaded(), true],
    [{ kind: "not-available" }, false],
  ] as [HistoryView, boolean][])("is offered for %j: %s", (view, offered) => {
    expect(offersDownload(view)).toBe(offered);
  });

  it("sits beside the heading of the panel", () => {
    const html = renderToStaticMarkup(<HistorySection organisationId={2} claimId={7} loadedAt={0} pending={false} />);
    expect(html).toContain("Download history");
    expect(html.indexOf(">History<")).toBeLessThan(html.indexOf("Download history"));
  });

  it("says Downloading… and cannot be clicked again while the file comes", () => {
    const idle = renderToStaticMarkup(<DownloadButton busy={false} message={undefined} onDownload={() => undefined} />);
    expect(idle).toContain("Download history");
    expect(idle).not.toMatch(/disabled=""/);
    const busy = renderToStaticMarkup(<DownloadButton busy message={undefined} onDownload={() => undefined} />);
    expect(busy).toContain("Downloading…");
    expect(busy).toMatch(/<button[^>]*disabled=""/);
  });

  it.each(["Sign in again to download the history.", "Downloading the history is not available yet.", "The history cannot be downloaded right now. Try again."])("shows the message %s", (message) => {
    expect(renderToStaticMarkup(<DownloadButton busy={false} message={message} onDownload={() => undefined} />)).toContain(message);
  });
});
