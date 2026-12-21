import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ClaimNote, NOTE_UNCONFIRMED, NOTES_NOT_AVAILABLE_NOW, type NotesView } from "./notes";
import { draftStillSent, NOTE_CHECKING, NOTES_FAILED, NOTES_NOT_AVAILABLE, NOTES_ROLE, NOTES_STAFF_ONLY, NotesArea, type NotesAreaProps, NotesSection, textErrorOf } from "./notes-section";

const AT = Date.parse("2026-12-20T16:10:00.000Z");
const NOTE: ClaimNote = {
  id: 11,
  claimId: 7,
  body: "Made-up note: called the holder.\nPhotos promised by Monday.",
  authorId: 3,
  author: "Avery Made-up",
  createdAt: "2026-12-20T15:00:00.000Z",
  corrects: null,
  corrected: true,
};
const CORRECTION: ClaimNote = {
  ...NOTE,
  id: 12,
  body: "Made-up correction: the photos came on Tuesday.",
  authorId: 4,
  author: "Morgan Made-up",
  createdAt: "2026-12-20T16:00:00.000Z",
  corrects: { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt },
  corrected: false,
};

const loaded = (fields: Partial<Extract<NotesView, { kind: "loaded" }>> = {}): NotesView => ({
  kind: "loaded",
  notes: [CORRECTION, NOTE],
  at: AT,
  nextCursor: null,
  refreshing: false,
  more: "idle",
  ...fields,
});

const FORM: NotesAreaProps["form"] = {
  draft: "",
  target: null,
  sending: false,
  checking: false,
  error: undefined,
  message: undefined,
  unconfirmed: false,
  onDraft: () => undefined,
  onSubmit: () => undefined,
  onReload: () => undefined,
};

const draw = (props: Partial<NotesAreaProps> = {}) =>
  renderToStaticMarkup(
    <NotesArea view={loaded()} canAdd form={FORM} onCorrect={() => undefined} onCancel={() => undefined} onOlder={() => undefined} onRetry={() => undefined} {...props} />,
  );

const textOf = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&quot;", '"');
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((match) => textOf(match[2] ?? ""));
const disabledButtons = (html: string) => [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].filter((match) => / disabled=""/.test(match[1] ?? "")).map((match) => textOf(match[2] ?? ""));

describe("the notes section", () => {
  it("says the notes are for staff, and starts loading", () => {
    const html = renderToStaticMarkup(
      <NotesSection organisationId={2} claimId={7} loadedAt={0} canAdd draft={{ body: "Made-up kept draft", target: null }} onDraft={() => undefined} onAdded={() => undefined} />,
    );
    expect(html).toContain(">Notes<");
    expect(html).toContain(NOTES_STAFF_ONLY);
    expect(html).toContain("Loading…");
  });

  it.each([
    ["loading", "Loading…"],
    [{ kind: "signed-out" }, "Sign in again to see the notes."],
    [{ kind: "not-available" }, NOTES_NOT_AVAILABLE],
    [loaded({ notes: [] }), "No notes yet."],
  ] as [NotesView, string][])("says what stands in its place for %j", (view, text) => {
    expect(draw({ view })).toContain(text);
  });

  it("offers to try again when the notes cannot be loaded, with no form and no notes", () => {
    const html = draw({ view: { kind: "failed" }, form: { ...FORM, draft: "Made-up draft" } });
    expect(html).toContain(NOTES_FAILED);
    expect(buttons(html)).toEqual(["Try again"]);
    expect(html).not.toContain("Made-up draft");
  });

  it("shows each note newest first with its author, how long ago and the exact moment, its new lines kept", () => {
    const html = draw();
    expect(html.indexOf("Morgan Made-up")).toBeLessThan(html.indexOf("Made-up note: called"));
    expect(html).toContain("10 minutes ago");
    expect(html).toContain('title="20 Dec 2026, 16:00 UTC"');
    expect(html).toContain('<time dateTime="2026-12-20T16:00:00.000Z"');
    expect(html).toContain("whitespace-pre-wrap");
    expect(html).toContain("Made-up note: called the holder.\nPhotos promised by Monday.");
  });

  it("names the note a correction corrects, and marks the corrected one", () => {
    const html = textOf(draw());
    expect(html).toContain("Corrects note #11 by Avery Made-up on 20 Dec 2026");
    expect(html).toContain("Corrected by a later note");
    expect(textOf(draw({ view: loaded({ notes: [{ ...NOTE, corrected: false }] }) }))).not.toMatch(/Correction of|Corrected by/);
  });

  it("gives the form and Correct on every note only to a role that may add notes", () => {
    const html = draw();
    expect(html).toContain("Add a note");
    expect(buttons(html)).toEqual(["Add note", "Correct", "Correct"]);
    expect(html).toContain("2,000 characters left.");
    const reader = draw({ canAdd: false, form: { ...FORM, draft: "Made-up draft" } });
    expect(reader).toContain(NOTES_ROLE);
    expect(buttons(reader)).toEqual([]);
    expect(reader).not.toContain("Made-up draft");
  });

  it("shows the number of every note, so notes of one author on one day are told apart", () => {
    const html = textOf(draw());
    expect(html).toContain("Note #12");
    expect(html).toContain("Note #11");
  });

  it("heads the form with the number of the note it corrects, with Cancel", () => {
    const html = draw({ form: { ...FORM, target: { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt }, draft: "Made-up fix" } });
    expect(buttons(html).slice(0, 2)).toEqual(["Cancel", "Add note"]);
    expect(textOf(html).indexOf("Correction of note #11 by Avery Made-up on 20 Dec 2026")).toBeLessThan(textOf(html).indexOf("Add a note"));
    expect(html).toContain("Made-up fix");
  });

  it("turns the text, Add note, Correct and Cancel off while a note is on its way", () => {
    const html = draw({ form: { ...FORM, sending: true, draft: "Made-up", target: { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt } } });
    expect(disabledButtons(html)).toEqual(["Cancel", "Adding…", "Correct", "Correct"]);
    expect(html).toMatch(/<fieldset[^>]*disabled=""|<textarea[^>]*disabled=""|data-disabled=""/);
  });

  it("keeps the draft and shows a refusal next to the text", () => {
    const html = draw({ form: { ...FORM, draft: " ", error: "Write a note of 1 to 2,000 characters." } });
    expect(html).toContain("Write a note of 1 to 2,000 characters.");
  });

  it("offers Reload notes, and sends nothing by itself, when the note could not be confirmed", () => {
    const html = draw({ form: { ...FORM, draft: "Made-up draft", message: NOTE_UNCONFIRMED, unconfirmed: true } });
    expect(html).toContain(NOTE_UNCONFIRMED);
    expect(buttons(html)).toContain("Reload notes");
    expect(html).toContain("Made-up draft");
    expect(buttons(draw({ form: { ...FORM, message: NOTES_NOT_AVAILABLE_NOW } }))).not.toContain("Reload notes");
  });

  it("while the notes load again to check an unconfirmed note, says so and keeps everything off, the draft kept", () => {
    const html = draw({ form: { ...FORM, draft: "Made-up draft", message: NOTE_UNCONFIRMED, unconfirmed: true, checking: true } });
    expect(html).toContain(NOTE_CHECKING);
    expect(html).not.toContain(NOTE_UNCONFIRMED);
    expect(buttons(html)).not.toContain("Reload notes");
    expect(disabledButtons(html)).toEqual(["Add note", "Correct", "Correct"]);
    expect(html).toContain("Made-up draft");
  });

  it("clears the draft after the check only while it is still the note that was sent", () => {
    const sent = { body: "Made-up note.", correctsId: 11, afterId: 12 };
    const target = { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt };
    expect(draftStillSent({ body: " Made-up note. \n", target }, sent)).toBe(true);
    expect(draftStillSent({ body: "Made-up note, changed.", target }, sent)).toBe(false);
    expect(draftStillSent({ body: "Made-up note.", target: null }, sent)).toBe(false);
  });

  it("offers older notes, off while the first page loads again, and says when they cannot be loaded", () => {
    expect(buttons(draw({ view: loaded({ nextCursor: "older" }) }))).toContain("Show older notes");
    expect(disabledButtons(draw({ view: loaded({ nextCursor: "older", refreshing: true }) }))).toContain("Show older notes");
    expect(draw({ view: loaded({ more: "failed" }) })).toContain("Older notes cannot be loaded right now.");
  });

  it("names only a refusal of the text next to it; every other result is a message", () => {
    expect(textErrorOf({ kind: "refused", message: "Made-up.", field: "body" })).toBe("Made-up.");
    expect(textErrorOf({ kind: "refused", message: "Made-up.", field: "correctsId" })).toBeUndefined();
    expect(textErrorOf({ kind: "unconfirmed" })).toBeUndefined();
    expect(textErrorOf(undefined)).toBeUndefined();
  });
});
