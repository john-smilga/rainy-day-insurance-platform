// Staff notes on a claim. The organisation comes from the address, the person and their role from the session. Notes
// are only ever added: a mistake is fixed by a correction, a later note that names the one it corrects. They come only
// from their own routes, never inside another answer, and the history records them without their text.

import { z } from "zod";
import type { AuditActor } from "./audit.js";
import { type Answer, type ClaimStore, DEFAULT_LIMIT, limitParam, NULL_CHARACTER, withoutNull } from "./claims.js";
import { apiError, type ErrorAnswer } from "./errors.js";
import { checkOrganisation, type FindOrganisation, LARGEST_ID, readId } from "./organisations.js";
import { type Role, rolesWith } from "./roles.js";

/** The longest note, in code points, as PostgreSQL's char_length counts them. */
export const NOTE_BODY_LIMIT = 2_000;

/** The note a correction corrects, named even when it is on another page. */
export type CorrectedNote = { id: number; author: string | null; createdAt: string };

/** A note as the API gives it. People are named, never by email. */
export type ClaimNote = {
  id: number;
  claimId: number;
  body: string;
  authorId: number;
  /** The name of the person who wrote it. */
  author: string | null;
  /** ISO 8601, in UTC. */
  createdAt: string;
  /** The note this one corrects, or nothing. */
  corrects: CorrectedNote | null;
  /** Whether a later note corrects this one. */
  corrected: boolean;
};

export type NotePage = { data: ClaimNote[]; nextCursor: string | null };

/** Where a page starts: below the note with this id, of this claim. */
export type NoteCursor = { claimId: number; id: number };

export type NewNote = { body: string; correctsId: number | null };

export type NoteStore = {
  /** Up to `limit` notes of one claim of the organisation, newest first, below the id `beforeId`. */
  list(organisationId: number, claimId: number, beforeId: number | null, limit: number): Promise<ClaimNote[]>;
  /** One note, only of that claim of that organisation. */
  find(organisationId: number, claimId: number, noteId: number): Promise<ClaimNote | undefined>;
  /**
   * Adds a note to a claim of the organisation, by the person of the organisation with this email when their role is
   * one of `roles`, correcting a note of the same claim or none. Nothing when nothing was added.
   */
  add(organisationId: number, claimId: number, note: NewNote, authorEmail: string, roles: readonly Role[], actor: AuditActor): Promise<ClaimNote | undefined>;
};

export type NoteParts = { find: FindOrganisation; claims: ClaimStore; notes: NoteStore };

const MESSAGES = {
  body: `Write a note of 1 to ${NOTE_BODY_LIMIT.toLocaleString("en-US")} characters.`,
  correctsId: "Choose a note of this claim to correct.",
  limit: "Ask for 1 to 50 notes at a time.",
  cursor: "This page link is not valid. Start again from the first page.",
} as const;

// Strict, so a field of another name is refused rather than dropped without a word. Trimmed at both ends only, so the
// new lines inside stay, and counted in code points, so an emoji is one.
const newNoteBody = z.strictObject({
  body: z
    .string()
    .trim()
    .refine((value) => {
      const length = [...value].length;
      return length >= 1 && length <= NOTE_BODY_LIMIT;
    })
    .refine(withoutNull, NULL_CHARACTER),
  correctsId: z.int().min(1).max(LARGEST_ID).optional(),
});

const isNoteField = (name: unknown): name is "body" | "correctsId" => name === "body" || name === "correctsId";

/** The body of a new note, checked: no field for a key of another name, else the first named input with its message. */
export function readNewNote(body: unknown): { ok: true; note: NewNote } | { ok: false; answer: ErrorAnswer } {
  const parsed = newNoteBody.safeParse(body);
  if (parsed.success) return { ok: true, note: { body: parsed.data.body, correctsId: parsed.data.correctsId ?? null } };
  if (parsed.error.issues.some((issue) => issue.code === "unrecognized_keys")) return { ok: false, answer: apiError("bad_request") };
  const issue = parsed.error.issues[0];
  const [name] = issue?.path ?? [];
  if (!isNoteField(name)) return { ok: false, answer: apiError("bad_request") };
  return { ok: false, answer: apiError("bad_request", { field: name, message: issue?.message === NULL_CHARACTER ? NULL_CHARACTER : MESSAGES[name] }) };
}

// The id is a whole number of the column's range, so the statement can compare it as an int.
const cursorShape = z.object({ c: z.int(), i: z.int().min(1).max(LARGEST_ID) });

/** The cursor as opaque text for the address. */
export function encodeNoteCursor({ claimId, id }: NoteCursor): string {
  return Buffer.from(JSON.stringify({ c: claimId, i: id })).toString("base64url");
}

/** The cursor in this text, or nothing when it is not one this API made. */
export function decodeNoteCursor(text: string): NoteCursor | undefined {
  if (!/^[\w-]+$/.test(text)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = cursorShape.safeParse(value);
  return parsed.success ? { claimId: parsed.data.c, id: parsed.data.i } : undefined;
}

// Not strict: a field of another name is dropped, as in the claim list.
const noteQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: limitParam.optional(),
});

const badQuery = (field: "cursor" | "limit"): ErrorAnswer => apiError("bad_request", { field, message: MESSAGES[field] });

/** The query string of a page of notes, checked. A cursor of another claim is refused. */
export function readNoteQuery(query: unknown, claimId: number): { ok: true; before: number | null; limit: number } | { ok: false; answer: ErrorAnswer } {
  const parsed = noteQuery.safeParse(query);
  if (!parsed.success) {
    const [name] = parsed.error.issues[0]?.path ?? [];
    return { ok: false, answer: badQuery(name === "cursor" ? "cursor" : "limit") };
  }
  const { cursor, limit = DEFAULT_LIMIT } = parsed.data;
  if (cursor === undefined) return { ok: true, before: null, limit };
  const before = decodeNoteCursor(cursor);
  if (before === undefined || before.claimId !== claimId) return { ok: false, answer: badQuery("cursor") };
  return { ok: true, before: before.id, limit };
}

/**
 * One page of a claim's notes, newest first. For staff only: no customer role may ever reach it, and a customer's view
 * of a claim must have answers of its own that never read the notes. The claim must be one of the organisation: a
 * claim of another is as unknown as one that does not exist, and its notes are never read. One more note than asked for
 * tells whether another page follows, and nothing of it is answered.
 */
export async function answerNotes(email: string, organisationId: unknown, claimId: unknown, query: unknown, { find, claims, notes }: NoteParts): Promise<Answer<NotePage>> {
  const checked = await checkOrganisation(email, organisationId, find, "claims.view");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readNoteQuery(query, id);
  if (!read.ok) return read.answer;
  if ((await claims.find(checked.id, id)) === undefined) return apiError("not_found");
  const rows = await notes.list(checked.id, id, read.before, read.limit + 1);
  const data = rows.slice(0, read.limit);
  const last = data.at(-1);
  const nextCursor = rows.length > read.limit && last ? encodeNoteCursor({ claimId: id, id: last.id }) : null;
  return { status: 200, body: { data, nextCursor } };
}

/**
 * Adds a note to a claim of the organisation, decided or not, by the signed-in person, correcting a note of the same
 * claim when one is named. It is added first; only when nothing was added are the reasons looked up, in this order: no
 * such claim, a note to correct that is not of this claim, and a person removed or without the permission a moment ago.
 */
export async function answerNoteAdding(email: string, organisationId: unknown, claimId: unknown, body: unknown, { find, claims, notes }: NoteParts): Promise<Answer<ClaimNote>> {
  const checked = await checkOrganisation(email, organisationId, find, "notes.add");
  if (!checked.ok) return checked.answer;
  const id = readId(claimId);
  if (id === undefined) return apiError("not_found");
  const read = readNewNote(body);
  if (!read.ok) return read.answer;
  const added = await notes.add(checked.id, id, read.note, email, rolesWith("notes.add"), { kind: "person", personId: checked.personId });
  if (added !== undefined) return { status: 201, body: added };
  if ((await claims.find(checked.id, id)) === undefined) return apiError("not_found");
  const { correctsId } = read.note;
  if (correctsId !== null && (await notes.find(checked.id, id, correctsId)) === undefined) return apiError("unknown_note", { field: "correctsId" });
  const again = await checkOrganisation(email, organisationId, find, "notes.add");
  return again.ok ? apiError("no_organisation") : again.answer;
}
