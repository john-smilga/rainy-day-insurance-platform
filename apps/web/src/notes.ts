import { api } from "./api";
import { bodyOf, readApiError } from "./claims";

/** The note a correction corrects: who wrote it and when, so a correction names it even when it is on another page. */
export type CorrectedNote = { id: number; author: string | null; createdAt: string };

/** A staff note of a claim, as the API gives it. Notes are never changed; a later note corrects one. */
export type ClaimNote = {
  id: number;
  claimId: number;
  body: string;
  authorId: number;
  author: string | null;
  createdAt: string;
  corrects: CorrectedNote | null;
  /** True when a later note corrects this one. */
  corrected: boolean;
};

export type NotePage = { data: ClaimNote[]; nextCursor: string | null };

function fieldsOf(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? new Map(Object.entries(value)) : undefined;
}

const isPositiveId = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value > 0;
const isMoment = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
const isTextOrNull = (value: unknown) => value === null || typeof value === "string";

function isCorrectedNote(value: unknown): value is CorrectedNote {
  const fields = fieldsOf(value);
  return fields !== undefined && isPositiveId(fields.get("id")) && isTextOrNull(fields.get("author")) && isMoment(fields.get("createdAt"));
}

export function isClaimNote(value: unknown): value is ClaimNote {
  const fields = fieldsOf(value);
  if (fields === undefined) return false;
  const corrects = fields.get("corrects");
  return (
    ["id", "claimId", "authorId"].every((name) => isPositiveId(fields.get(name))) &&
    typeof fields.get("body") === "string" &&
    isTextOrNull(fields.get("author")) &&
    isMoment(fields.get("createdAt")) &&
    (corrects === null || isCorrectedNote(corrects)) &&
    typeof fields.get("corrected") === "boolean"
  );
}

export function isNotePage(value: unknown): value is NotePage {
  const fields = fieldsOf(value);
  const data = fields?.get("data");
  const nextCursor = fields?.get("nextCursor");
  return Array.isArray(data) && data.every(isClaimNote) && (nextCursor === null || typeof nextCursor === "string");
}

/**
 * What a page of the notes came to, with the moment it arrived. "not-available" is any 404: the claim itself was just
 * loaded, so a 404 here is an API without the notes, such as an older one.
 */
export type NoteOutcome = { kind: "loaded"; page: NotePage; at: number } | { kind: "signed-out" } | { kind: "not-available" } | { kind: "failed" };

const TIMEOUT_MS = 8_000;

const notesAddress = (organisationId: number, claimId: number) => `/api/v1/organisations/${organisationId}/claims/${claimId}/notes`;

/** A page of the notes of the claim, newest first; failed when any of them belongs to another claim. */
export async function loadNotes(organisationId: number, claimId: number, cursor: string | null, signal: AbortSignal, now: () => number = Date.now): Promise<NoteOutcome> {
  const query = cursor === null ? "" : `?${new URLSearchParams({ cursor }).toString()}`;
  try {
    const response = await api(`${notesAddress(organisationId, claimId)}${query}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404) return { kind: "not-available" };
    const body = await bodyOf(response);
    if (!response.ok || !isNotePage(body) || body.data.some((note) => note.claimId !== claimId)) return { kind: "failed" };
    return { kind: "loaded", page: body, at: now() };
  } catch {
    return { kind: "failed" };
  }
}

/** The most characters of a note, counted in code points without the spaces around it, as the API counts them. */
export const NOTE_BODY_LIMIT = 2_000;

/** The characters a note may still take. */
export const charactersLeft = (text: string) => NOTE_BODY_LIMIT - [...text.trim()].length;

/** The error of a note's text, with the same limits as the API, or none. */
export function checkNoteBody(text: string): string | undefined {
  if (text.includes("\u0000")) return "Remove the null character from this text.";
  const { length } = [...text.trim()];
  if (length === 0) return "Write the note.";
  return length <= NOTE_BODY_LIMIT ? undefined : `Keep the note to ${NOTE_BODY_LIMIT.toLocaleString("en-US")} characters; this has ${length.toLocaleString("en-US")}.`;
}

/**
 * What adding a note came to. "not-available" is any 404: the claim was just loaded, so a 404 is an API without the
 * notes, such as an older one after a rollback. "unconfirmed" is an answer that never came, or one that confirms nothing,
 * such as a server error: the note may have been added.
 */
export type NoteResult =
  | { kind: "added"; note: ClaimNote }
  | { kind: "refused"; message: string; field?: string }
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "unconfirmed" };

export const NOTES_NOT_AVAILABLE_NOW = "Notes are not available right now.";
export const NOTE_UNCONFIRMED = "We could not confirm the note was added. Check the notes before adding it again.";

/**
 * Adds a note to the claim, as a correction of `correctsId` when given. Only a note of that claim, with the text sent
 * once trimmed and the same note corrected, confirms it.
 */
export async function addNote(organisationId: number, claimId: number, body: string, correctsId: number | null = null): Promise<NoteResult> {
  const sent = correctsId === null ? { body } : { body, correctsId };
  let response: Response;
  try {
    response = await api(notesAddress(organisationId, claimId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sent),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // A time limit or a dropped connection: the API may have added the note all the same.
    return { kind: "unconfirmed" };
  }
  if (response.status === 401) return { kind: "signed-out" };
  const answer = await bodyOf(response);
  if (response.ok) {
    const confirmed = isClaimNote(answer) && answer.claimId === claimId && answer.body === body.trim() && (answer.corrects?.id ?? null) === correctsId;
    return confirmed ? { kind: "added", note: answer } : { kind: "unconfirmed" };
  }
  if (response.status === 404) return { kind: "not-available" };
  // Only these are clear refusals. Any other answer says nothing about whether the note was added.
  if (![400, 403, 422].includes(response.status)) return { kind: "unconfirmed" };
  const error = readApiError(answer);
  const message = error?.message ?? "The note was not accepted.";
  return error?.field === undefined ? { kind: "refused", message } : { kind: "refused", message, field: error.field };
}

/** The message after adding a note, if any. */
export function noteMessage(result: NoteResult | undefined): string | undefined {
  if (result === undefined || result.kind === "added") return undefined;
  if (result.kind === "refused") return result.message;
  if (result.kind === "not-available") return NOTES_NOT_AVAILABLE_NOW;
  if (result.kind === "signed-out") return "Sign in again to add notes.";
  return NOTE_UNCONFIRMED;
}

/**
 * What the section shows. `refreshing` is a first page being loaded again while the notes stay. `more` is the state of
 * the older page asked for.
 */
export type NotesView =
  | "loading"
  | { kind: "signed-out" }
  | { kind: "not-available" }
  | { kind: "failed" }
  | { kind: "loaded"; notes: ClaimNote[]; at: number; nextCursor: string | null; refreshing: boolean; more: "idle" | "loading" | "failed" };

/**
 * The notes of one claim, and which first page they came from. `wanted` is what the first page was asked for. Each first
 * page is a new generation, so an older page asked before it is dropped.
 */
export type NotesState = { key: string; generation: number; wanted: string; view: NotesView };

/** A question for an older page: the notes it was asked for, and the cursor it was asked with. */
export type OlderNotesRequest = { key: string; generation: number; cursor: string };

/** What the first page is asked for: the load of the claim it follows, the tries after a failure and the notes added. */
export const notesWanted = (loadedAt: number, tries: number, added: number) => `${loadedAt} ${tries} ${added}`;

function firstNotes(outcome: NoteOutcome): NotesView {
  if (outcome.kind !== "loaded") return { kind: outcome.kind };
  const { page, at } = outcome;
  return { kind: "loaded", notes: page.data, at, nextCursor: page.nextCursor, refreshing: false, more: "idle" };
}

/**
 * The state after a first page arrived. A first page of an older load than the one shown is dropped. A failure
 * replaces the notes shown, so a list that could not be refreshed is never acted on.
 */
export function arrivedNotes(state: NotesState | undefined, key: string, wanted: string, outcome: NoteOutcome): NotesState {
  return { key, generation: (state?.generation ?? 0) + 1, wanted, view: firstNotes(outcome) };
}

/** What the section shows now: nothing of another claim, and the notes kept while their first page loads again. */
export function shownNotes(state: NotesState | undefined, key: string, wanted: string): NotesView {
  if (state === undefined || state.key !== key) return "loading";
  if (state.wanted === wanted) return state.view;
  return state.view !== "loading" && state.view.kind === "loaded" ? { ...state.view, refreshing: true } : "loading";
}

/** Starts asking for an older page, when one can be asked for now: never while the first page loads again. */
export function startOlderNotes(state: NotesState | undefined, key: string, wanted: string): { state: NotesState; request: OlderNotesRequest } | undefined {
  const view = shownNotes(state, key, wanted);
  if (state === undefined || view === "loading" || view.kind !== "loaded" || view.refreshing || view.nextCursor === null || view.more === "loading") return undefined;
  return { state: { ...state, view: { ...view, more: "loading" } }, request: { key: state.key, generation: state.generation, cursor: view.nextCursor } };
}

/** Adds an older page below the notes shown, only to the notes that asked for it, while they still end at the same cursor. */
export function finishOlderNotes(state: NotesState, request: OlderNotesRequest, outcome: NoteOutcome): NotesState {
  const { view } = state;
  const current = state.key === request.key && state.generation === request.generation && view !== "loading" && view.kind === "loaded" && view.nextCursor === request.cursor;
  if (!current) return state;
  if (outcome.kind === "signed-out") return { ...state, view: { kind: "signed-out" } };
  if (outcome.kind !== "loaded") return { ...state, view: { ...view, more: "failed" } };
  const shown = new Set(view.notes.map((note) => note.id));
  const notes = [...view.notes, ...outcome.page.data.filter((note) => !shown.has(note.id))];
  return { ...state, view: { ...view, notes, nextCursor: outcome.page.nextCursor, more: "idle" } };
}

/** A note to send: its text and the note it corrects, if any. */
export type NoteDraft = { body: string; correctsId: number | null };

/**
 * Sends the notes of one section, one at a time: a second send while one is on its way, as from a double click, sends
 * nothing. A result is handed on only while the section is there.
 */
export function createNoteSender(add: (draft: NoteDraft) => Promise<NoteResult>) {
  let active = false;
  let sending = false;
  return {
    start(): void {
      active = true;
    },
    stop(): void {
      active = false;
    },
    /** Sends the draft, hands its result to `handle`, and says whether it went. */
    send(draft: NoteDraft, handle: (result: NoteResult) => void): boolean {
      if (sending) return false;
      sending = true;
      void add(draft).then((result) => {
        sending = false;
        if (active) handle(result);
      });
      return true;
    },
  };
}

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });

/** The short reference of a note, which tells apart notes of one author on one day. */
export const noteReference = (id: number) => `Note #${id}`;

/** The day of a note in UTC, as every other date of the claim page. */
const dayOf = (createdAt: string) => day.format(new Date(createdAt));

/** "Correction of note #11 by {author} on {date}": the heading of the form while it corrects a note. */
export const correctionHeading = (note: CorrectedNote) => `Correction of note #${note.id} by ${note.author ?? "Unknown"} on ${dayOf(note.createdAt)}`;

/** "Corrects note #11 by {author} on {date}": the line of a correction that names the note it corrects. */
export const correctsLine = (note: CorrectedNote) => `Corrects note #${note.id} by ${note.author ?? "Unknown"} on ${dayOf(note.createdAt)}`;

/**
 * The note being written on one claim and the note it corrects, kept by the claim page with the key of its organisation
 * and claim, so they stay while the sections are gone for a while and never move to another claim.
 */
export type StaffNoteDraft = { key: string; body: string; target: CorrectedNote | null };

/** The draft of this claim, or a new, empty one. */
export const noteDraftFor = (draft: StaffNoteDraft | undefined, key: string): StaffNoteDraft => (draft?.key === key ? draft : { key, body: "", target: null });

/** A note whose add was not confirmed: what was sent, and the newest note shown before it was sent. */
export type NoteCheck = { body: string; correctsId: number | null; afterId: number };

/** The newest note a view shows, or 0. */
export const newestNoteId = (view: NotesView): number => (view === "loading" || view.kind !== "loaded" ? 0 : Math.max(0, ...view.notes.map((note) => note.id)));

/**
 * What a first page loaded after an unconfirmed add says about it: "found" when it holds a note newer than those shown
 * before the send, with the same text and the same note corrected; "missing" when it does not; "failed" when it did not load.
 */
export function checkedNote(outcome: NoteOutcome, check: NoteCheck): "found" | "missing" | "failed" {
  if (outcome.kind !== "loaded") return "failed";
  const found = outcome.page.data.some((note) => note.id > check.afterId && note.body === check.body && (note.corrects?.id ?? null) === check.correctsId);
  return found ? "found" : "missing";
}
