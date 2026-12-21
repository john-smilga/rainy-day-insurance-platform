import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addNote,
  arrivedNotes,
  charactersLeft,
  checkNoteBody,
  type ClaimNote,
  checkedNote,
  correctionHeading,
  correctsLine,
  createNoteSender,
  finishOlderNotes,
  isClaimNote,
  isNotePage,
  loadNotes,
  newestNoteId,
  noteDraftFor,
  noteReference,
  NOTE_UNCONFIRMED,
  noteMessage,
  type NoteResult,
  NOTES_NOT_AVAILABLE_NOW,
  type NotesState,
  notesWanted,
  shownNotes,
  startOlderNotes,
} from "./notes";

const NOTE: ClaimNote = {
  id: 11,
  claimId: 7,
  body: "Made-up note: called the holder.\nPhotos promised by Monday.",
  authorId: 3,
  author: "Avery Made-up",
  createdAt: "2026-12-20T15:00:00.000Z",
  corrects: null,
  corrected: false,
};
const CORRECTION: ClaimNote = { ...NOTE, id: 12, body: "Made-up correction: photos came on Tuesday.", authorId: 4, author: "Morgan Made-up", corrects: { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt } };

const errorOf = (code: string, message: string, field?: string) => ({ error: { code, message, ...(field ? { field } : {}) } });

function answering(answer: () => Promise<Response>) {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe("the shape of notes", () => {
  it("takes a note, a correction, and one without an author's name", () => {
    expect([isClaimNote(NOTE), isClaimNote(CORRECTION), isClaimNote({ ...NOTE, author: null })]).toEqual([true, true, true]);
  });

  it.each([
    { ...NOTE, id: 0 },
    { ...NOTE, claimId: "7" },
    { ...NOTE, body: null },
    { ...NOTE, createdAt: "yesterday" },
    { ...NOTE, corrects: { id: 11 } },
    { ...NOTE, corrected: "no" },
    { ...NOTE, authorId: undefined },
  ])("refuses %j", (note) => {
    expect(isClaimNote(note)).toBe(false);
  });

  it("takes a page with a cursor or none, and refuses one with a wrong note", () => {
    expect(isNotePage({ data: [NOTE], nextCursor: "made-up" })).toBe(true);
    expect(isNotePage({ data: [], nextCursor: null })).toBe(true);
    expect(isNotePage({ data: [{ ...NOTE, id: -1 }], nextCursor: null })).toBe(false);
    expect(isNotePage({ data: [NOTE] })).toBe(false);
  });
});

describe("loadNotes", () => {
  it("asks for the notes of the claim, with the cursor, and gives the page with the moment it arrived", async () => {
    const fetch = answering(async () => Response.json({ data: [CORRECTION, NOTE], nextCursor: "next" }));
    expect(await loadNotes(2, 7, null, new AbortController().signal, () => 99)).toEqual({ kind: "loaded", page: { data: [CORRECTION, NOTE], nextCursor: "next" }, at: 99 });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/notes");
    await loadNotes(2, 7, "a b", new AbortController().signal);
    expect(fetch.mock.calls[1]?.[0]).toBe("/api/v1/organisations/2/claims/7/notes?cursor=a+b");
  });

  it.each([
    [401, {}, { kind: "signed-out" }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [500, errorOf("failed", "Something went wrong."), { kind: "failed" }],
    [200, { data: [{ ...NOTE, claimId: 8 }], nextCursor: null }, { kind: "failed" }],
    [200, { notes: [] }, { kind: "failed" }],
  ])("reads a %i answer", async (status, body, outcome) => {
    answering(async () => Response.json(body, { status }));
    expect(await loadNotes(2, 7, null, new AbortController().signal)).toEqual(outcome);
  });

  it("fails when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await loadNotes(2, 7, null, new AbortController().signal)).toEqual({ kind: "failed" });
  });
});

describe("checkNoteBody", () => {
  it("counts code points without the spaces around, as the API does", () => {
    expect(checkNoteBody(` ${"🌧".repeat(2_000)} \n`)).toBeUndefined();
    expect(checkNoteBody("a".repeat(2_001))).toBe("Keep the note to 2,000 characters; this has 2,001.");
    expect(checkNoteBody(" \n\t ")).toBe("Write the note.");
    expect(checkNoteBody("Made-up\u0000")).toBe("Remove the null character from this text.");
    expect([charactersLeft("  Made-up  "), charactersLeft("🌧".repeat(2_001))]).toEqual([1_993, -1]);
  });
});

describe("addNote", () => {
  it("sends the text, and the note it corrects only when there is one, as JSON", async () => {
    const fetch = answering(async () => Response.json(NOTE, { status: 201 }));
    expect(await addNote(2, 7, NOTE.body)).toEqual({ kind: "added", note: NOTE });
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/organisations/2/claims/7/notes");
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ body: NOTE.body }) });
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Content-Type")).toBe("application/json");
    answering(async () => Response.json(CORRECTION, { status: 201 }));
    expect(await addNote(2, 7, CORRECTION.body, 11)).toEqual({ kind: "added", note: CORRECTION });
  });

  it("is confirmed only by a note of the same claim, text and corrected note", async () => {
    for (const answer of [{ ...NOTE, claimId: 8 }, { ...NOTE, body: "Another made-up note." }, CORRECTION, { id: 11 }]) {
      answering(async () => Response.json(answer, { status: 201 }));
      expect(await addNote(2, 7, NOTE.body)).toEqual({ kind: "unconfirmed" });
    }
    answering(async () => Response.json(NOTE, { status: 201 }));
    expect(await addNote(2, 7, NOTE.body, 11)).toEqual({ kind: "unconfirmed" });
  });

  it.each([
    [400, errorOf("bad_request", "Write a note of 1 to 2,000 characters.", "body"), { kind: "refused", message: "Write a note of 1 to 2,000 characters.", field: "body" }],
    [403, errorOf("not_permitted", "Your role cannot do this."), { kind: "refused", message: "Your role cannot do this." }],
    [422, errorOf("unknown_note", "Choose a note of this claim to correct.", "correctsId"), { kind: "refused", message: "Choose a note of this claim to correct.", field: "correctsId" }],
    [404, errorOf("not_found", "Not found."), { kind: "not-available" }],
    [401, {}, { kind: "signed-out" }],
    [500, errorOf("failed", "Something went wrong."), { kind: "unconfirmed" }],
    [502, {}, { kind: "unconfirmed" }],
  ])("reads a %i answer", async (status, body, result) => {
    answering(async () => Response.json(body, { status }));
    expect(await addNote(2, 7, NOTE.body)).toEqual(result);
  });

  it("is unconfirmed when no answer comes", async () => {
    answering(() => Promise.reject(new Error("made-up network failure")));
    expect(await addNote(2, 7, NOTE.body)).toEqual({ kind: "unconfirmed" });
  });

  it("words each result", () => {
    expect(noteMessage({ kind: "added", note: NOTE })).toBeUndefined();
    expect(noteMessage({ kind: "refused", message: "Made-up refusal." })).toBe("Made-up refusal.");
    expect(noteMessage({ kind: "not-available" })).toBe(NOTES_NOT_AVAILABLE_NOW);
    expect(noteMessage({ kind: "unconfirmed" })).toBe(NOTE_UNCONFIRMED);
    expect(noteMessage({ kind: "signed-out" })).toBe("Sign in again to add notes.");
  });

  it("names the corrected note by its number, author and day in UTC, so notes of one author on one day are told apart", () => {
    expect(correctionHeading({ id: 11, author: "Avery Made-up", createdAt: "2026-12-20T23:30:00.000Z" })).toBe("Correction of note #11 by Avery Made-up on 20 Dec 2026");
    expect(correctionHeading({ id: 12, author: "Avery Made-up", createdAt: "2026-12-20T23:40:00.000Z" })).toBe("Correction of note #12 by Avery Made-up on 20 Dec 2026");
    expect(correctsLine({ id: 11, author: null, createdAt: "2026-12-20T15:00:00.000Z" })).toBe("Corrects note #11 by Unknown on 20 Dec 2026");
    expect(noteReference(123)).toBe("Note #123");
  });
});

describe("the sender of notes", () => {
  it("sends one note at a time, so a double click sends one, and hands on the result only while the section is there", async () => {
    let finish: (result: NoteResult) => void = () => undefined;
    const add = vi.fn(() => new Promise<NoteResult>((resolve) => (finish = resolve)));
    const handled: NoteResult[] = [];
    const sender = createNoteSender(add);
    sender.start();
    expect(sender.send({ body: "Made-up.", correctsId: null }, (result) => handled.push(result))).toBe(true);
    expect(sender.send({ body: "Made-up.", correctsId: null }, (result) => handled.push(result))).toBe(false);
    expect(add).toHaveBeenCalledTimes(1);
    finish({ kind: "added", note: NOTE });
    await vi.waitFor(() => expect(handled).toEqual([{ kind: "added", note: NOTE }]));
    expect(sender.send({ body: "Made-up again.", correctsId: 11 }, (result) => handled.push(result))).toBe(true);
    expect(add).toHaveBeenLastCalledWith({ body: "Made-up again.", correctsId: 11 });
    sender.stop();
    finish({ kind: "unconfirmed" });
    await Promise.resolve();
    await Promise.resolve();
    expect(handled).toHaveLength(1);
  });
});

describe("the state of the notes", () => {
  const KEY = "2 7";
  const loaded = (data: ClaimNote[], nextCursor: string | null = null, at = 5) => ({ kind: "loaded" as const, page: { data, nextCursor }, at });

  it("shows nothing of another claim, and keeps the notes while their first page loads again", () => {
    const first = arrivedNotes(undefined, KEY, notesWanted(1, 0, 0), loaded([NOTE]));
    expect(shownNotes(first, "2 8", notesWanted(1, 0, 0))).toBe("loading");
    expect(shownNotes(first, KEY, notesWanted(1, 0, 0))).toMatchObject({ kind: "loaded", notes: [NOTE], refreshing: false });
    expect(shownNotes(first, KEY, notesWanted(2, 0, 0))).toMatchObject({ kind: "loaded", notes: [NOTE], refreshing: true });
    expect(shownNotes(first, KEY, notesWanted(1, 0, 1))).toMatchObject({ refreshing: true });
  });

  it("drops a list that could not be refreshed, so it is never acted on, and offers to try again", () => {
    const first = arrivedNotes(undefined, KEY, notesWanted(1, 0, 0), loaded([NOTE]));
    const failed = arrivedNotes(first, KEY, notesWanted(2, 0, 0), { kind: "failed" });
    expect(shownNotes(failed, KEY, notesWanted(2, 0, 0))).toEqual({ kind: "failed" });
    expect(shownNotes(failed, KEY, notesWanted(2, 1, 0))).toBe("loading");
  });

  it("adds an older page once, below, and drops one asked before a newer first page", () => {
    const wanted = notesWanted(1, 0, 0);
    const first = arrivedNotes(undefined, KEY, wanted, loaded([CORRECTION], "older"));
    const started = startOlderNotes(first, KEY, wanted);
    expect(started?.request).toEqual({ key: KEY, generation: 1, cursor: "older" });
    if (started === undefined) throw new Error("not started");
    expect(startOlderNotes(started.state, KEY, wanted)).toBeUndefined();
    const done = finishOlderNotes(started.state, started.request, loaded([CORRECTION, NOTE]));
    expect(shownNotes(done, KEY, wanted)).toMatchObject({ notes: [CORRECTION, NOTE], nextCursor: null, more: "idle" });
    const newer = arrivedNotes(started.state, KEY, notesWanted(2, 0, 0), loaded([CORRECTION], "older"));
    expect(finishOlderNotes(newer, started.request, loaded([NOTE]))).toBe(newer);
    expect(finishOlderNotes(started.state, started.request, { kind: "failed" }).view).toMatchObject({ notes: [CORRECTION], more: "failed" });
    expect(startOlderNotes(first, KEY, notesWanted(2, 0, 0))).toBeUndefined();
  });

  it("starts no older page without a cursor", () => {
    const state: NotesState = arrivedNotes(undefined, KEY, notesWanted(1, 0, 0), loaded([NOTE]));
    expect(startOlderNotes(state, KEY, notesWanted(1, 0, 0))).toBeUndefined();
  });
});

describe("the draft kept by the claim page", () => {
  it("belongs to one organisation and claim, and starts empty for another", () => {
    const kept = { key: "2 7", body: "Made-up draft", target: { id: 11, author: "Avery Made-up", createdAt: NOTE.createdAt } };
    expect(noteDraftFor(kept, "2 7")).toBe(kept);
    expect(noteDraftFor(kept, "2 8")).toEqual({ key: "2 8", body: "", target: null });
    expect(noteDraftFor(undefined, "2 7")).toEqual({ key: "2 7", body: "", target: null });
  });
});

describe("the check after an unconfirmed add", () => {
  const loaded = (data: ClaimNote[]) => ({ kind: "loaded" as const, page: { data, nextCursor: null }, at: 5 });

  it("finds only a newer note with the same text and the same note corrected", () => {
    const check = { body: CORRECTION.body, correctsId: 11, afterId: 11 };
    expect(checkedNote(loaded([CORRECTION, NOTE]), check)).toBe("found");
    expect(checkedNote(loaded([NOTE]), check)).toBe("missing");
    expect(checkedNote(loaded([CORRECTION]), { ...check, afterId: 12 })).toBe("missing");
    expect(checkedNote(loaded([CORRECTION]), { ...check, correctsId: null })).toBe("missing");
    expect(checkedNote(loaded([{ ...CORRECTION, body: "Another made-up text." }]), check)).toBe("missing");
    expect(checkedNote({ kind: "failed" }, check)).toBe("failed");
  });

  it("starts after the newest note shown", () => {
    expect(newestNoteId({ kind: "loaded", notes: [CORRECTION, NOTE], at: 5, nextCursor: null, refreshing: false, more: "idle" })).toBe(12);
    expect(newestNoteId({ kind: "loaded", notes: [], at: 5, nextCursor: null, refreshing: false, more: "idle" })).toBe(0);
    expect(newestNoteId("loading")).toBe(0);
  });
});
