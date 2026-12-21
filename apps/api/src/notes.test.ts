import { describe, expect, it, vi } from "vitest";
import type { Claim, ClaimStore } from "./claims.js";
import { type ClaimNote, decodeNoteCursor, encodeNoteCursor, NOTE_BODY_LIMIT, type NoteStore, answerNoteAdding, answerNotes, readNewNote, readNoteQuery } from "./notes.js";
import type { FindOrganisation, Membership } from "./organisations.js";

const UMBRELLA = { id: 1, name: "Umbrella & Sons" };
const MEMBERS: Record<string, Membership> = {
  "avery@example.com": { ...UMBRELLA, role: "handler", personId: 3 },
  "quinn@example.com": { ...UMBRELLA, role: "admin", personId: 5 },
};

const CLAIM = { id: 4, status: "approved" } as const satisfies Partial<Claim>;

const NOTE: ClaimNote = { id: 11, claimId: 4, body: "Made-up note.", authorId: 3, author: "Avery Example", createdAt: "2026-12-20T15:00:00.000Z", corrects: null, corrected: false };

function partsWith({ members = MEMBERS, notes = [NOTE], added }: { members?: Record<string, Membership>; notes?: ClaimNote[]; added?: ClaimNote } = {}) {
  const asked: string[] = [];
  const find: FindOrganisation = vi.fn(async (email: string) => members[email]);
  const claims = {
    find: vi.fn(async (tenant: number, id: number) => {
      asked.push("claims.find");
      return tenant === 1 && id === CLAIM.id ? CLAIM : undefined;
    }),
  } as unknown as ClaimStore;
  const store: NoteStore = {
    list: vi.fn(async () => {
      asked.push("notes.list");
      return notes;
    }),
    find: vi.fn(async (_tenant: number, _claim: number, id: number) => {
      asked.push("notes.find");
      return notes.find((note) => note.id === id);
    }),
    add: vi.fn(async () => {
      asked.push("notes.add");
      return added;
    }),
  };
  return { parts: { find, claims, notes: store }, asked, store };
}

describe("readNewNote", () => {
  it("trims the ends and keeps the new lines inside", () => {
    expect(readNewNote({ body: "  \n Made-up line one\n\nline two \t\n" })).toEqual({ ok: true, note: { body: "Made-up line one\n\nline two", correctsId: null } });
    expect(readNewNote({ body: "Made-up", correctsId: 7 })).toEqual({ ok: true, note: { body: "Made-up", correctsId: 7 } });
  });

  it("counts code points, so 2,000 emoji are taken and 2,001 characters are not", () => {
    expect(readNewNote({ body: "😀".repeat(NOTE_BODY_LIMIT) }).ok).toBe(true);
    for (const body of ["", "   \n\t ", "a".repeat(NOTE_BODY_LIMIT + 1)]) {
      expect(readNewNote({ body })).toEqual({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", message: "Write a note of 1 to 2,000 characters.", field: "body" } } } });
    }
  });

  it("refuses a null character with its own message", () => {
    expect(readNewNote({ body: "Made-up\u0000note" })).toEqual({
      ok: false,
      answer: { status: 400, body: { error: { code: "bad_request", message: "Remove the null character from this text.", field: "body" } } },
    });
  });

  it.each([0, 1.5, "7", -1, 2_147_483_648, null])("refuses %j as the note to correct", (correctsId) => {
    const read = readNewNote({ body: "Made-up", correctsId });
    expect(read.ok ? undefined : read.answer.body.error.field).toBe("correctsId");
  });

  it("refuses a key of another name without naming a field, and a body that is no object", () => {
    expect(readNewNote({ body: "Made-up", author: 3 })).toEqual({ ok: false, answer: { status: 400, body: { error: { code: "bad_request", message: "The request is not valid." } } } });
    expect(readNewNote(undefined).ok).toBe(false);
    expect(readNewNote({}).ok ? undefined : "refused").toBe("refused");
  });
});

describe("readNoteQuery", () => {
  it("gives the first page of 20 without a query, and drops keys of another name", () => {
    expect(readNoteQuery({ order: "oldest" }, 4)).toEqual({ ok: true, before: null, limit: 20 });
    expect(readNoteQuery({ limit: "5" }, 4)).toEqual({ ok: true, before: null, limit: 5 });
  });

  it("follows a cursor of the same claim, and refuses one of another claim, of bad text or of an id out of range", () => {
    expect(readNoteQuery({ cursor: encodeNoteCursor({ claimId: 4, id: 9 }) }, 4)).toEqual({ ok: true, before: 9, limit: 20 });
    const outOfRange = Buffer.from(JSON.stringify({ c: 4, i: 2_147_483_648 })).toString("base64url");
    for (const cursor of [encodeNoteCursor({ claimId: 5, id: 9 }), "not a cursor", outOfRange, Buffer.from(JSON.stringify({ c: 4, i: "9" })).toString("base64url")]) {
      const read = readNoteQuery({ cursor }, 4);
      expect(read.ok ? undefined : read.answer.body.error.field).toBe("cursor");
    }
  });

  it.each(["0", "51", "two"])("refuses a limit of %s", (limit) => {
    const read = readNoteQuery({ limit }, 4);
    expect(read.ok ? undefined : read.answer.body.error.field).toBe("limit");
  });

  it("round-trips a cursor", () => {
    expect(decodeNoteCursor(encodeNoteCursor({ claimId: 4, id: 2_147_483_647 }))).toEqual({ claimId: 4, id: 2_147_483_647 });
    expect(decodeNoteCursor("%%%")).toBeUndefined();
  });
});

describe("answerNotes", () => {
  it("looks the claim up in the organisation before any note is read, and asks for one more than shown", async () => {
    const { parts, asked, store } = partsWith();
    const answer = await answerNotes("avery@example.com", "1", "4", { limit: "1" }, parts);
    expect(asked).toEqual(["claims.find", "notes.list"]);
    expect(store.list).toHaveBeenCalledWith(1, 4, null, 2);
    expect(answer).toEqual({ status: 200, body: { data: [NOTE], nextCursor: null } });
  });

  it("gives a cursor from the last note shown only when one more came back", async () => {
    const { parts } = partsWith({ notes: [NOTE, { ...NOTE, id: 10 }] });
    const answer = await answerNotes("avery@example.com", "1", "4", { limit: "1" }, parts);
    expect(answer).toEqual({ status: 200, body: { data: [NOTE], nextCursor: encodeNoteCursor({ claimId: 4, id: 11 }) } });
  });

  it("lets every role read, the admin included", async () => {
    const { parts } = partsWith();
    expect((await answerNotes("quinn@example.com", "1", "4", {}, parts)).status).toBe(200);
  });

  it("answers 404 for another organisation or another claim, and reads no note", async () => {
    for (const [organisation, claim] of [
      ["2", "4"],
      ["1", "5"],
      ["1", "0"],
    ]) {
      const { parts, store } = partsWith();
      expect((await answerNotes("avery@example.com", organisation, claim, {}, parts)).status).toBe(404);
      expect(store.list).not.toHaveBeenCalled();
    }
  });
});

describe("answerNoteAdding", () => {
  it("adds as the signed-in person, with the roles that may add notes, on a decided claim too", async () => {
    const { parts, store } = partsWith({ added: { ...NOTE, id: 12 } });
    const answer = await answerNoteAdding("avery@example.com", "1", "4", { body: " Made-up. " }, parts);
    expect(answer).toEqual({ status: 201, body: { ...NOTE, id: 12 } });
    expect(store.add).toHaveBeenCalledWith(1, 4, { body: "Made-up.", correctsId: null }, "avery@example.com", ["handler", "adjuster", "manager"], { kind: "person", personId: 3 });
  });

  it("answers 403 to an admin, and asks nothing", async () => {
    const { parts, asked } = partsWith();
    const answer = await answerNoteAdding("quinn@example.com", "1", "4", { body: "Made-up." }, parts);
    expect(answer.status).toBe(403);
    expect(asked).toEqual([]);
  });

  it("answers 404 for another organisation, and asks nothing", async () => {
    const { parts, asked } = partsWith();
    expect((await answerNoteAdding("avery@example.com", "2", "4", { body: "Made-up." }, parts)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("checks the body before anything is written", async () => {
    const { parts, asked } = partsWith();
    expect((await answerNoteAdding("avery@example.com", "1", "4", { body: " " }, parts)).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("gives the reasons in order when nothing was added: no claim, then a note of another claim, then the membership", async () => {
    const missingClaim = partsWith();
    expect((await answerNoteAdding("avery@example.com", "1", "5", { body: "Made-up.", correctsId: 11 }, missingClaim.parts)).status).toBe(404);
    expect(missingClaim.asked).toEqual(["notes.add", "claims.find"]);

    const otherNote = partsWith();
    const unknown = await answerNoteAdding("avery@example.com", "1", "4", { body: "Made-up.", correctsId: 99 }, otherNote.parts);
    expect(unknown).toEqual({ status: 422, body: { error: { code: "unknown_note", message: "Choose a note of this claim to correct.", field: "correctsId" } } });
    expect(otherNote.asked).toEqual(["notes.add", "claims.find", "notes.find"]);

    const removed = partsWith();
    const find = vi.fn(async (email: string) => (vi.mocked(find).mock.calls.length > 1 ? undefined : MEMBERS[email]));
    const answer = await answerNoteAdding("avery@example.com", "1", "4", { body: "Made-up.", correctsId: 11 }, { ...removed.parts, find });
    expect(answer).toEqual({ status: 403, body: { error: { code: "no_organisation", message: "Your account has no organisation." } } });
  });

  it("answers 403 no_organisation when the person still belongs but nothing was added", async () => {
    const { parts } = partsWith();
    const answer = await answerNoteAdding("avery@example.com", "1", "4", { body: "Made-up." }, parts);
    expect(answer.status).toBe(403);
    expect(answer.body).toEqual({ error: { code: "no_organisation", message: "Your account has no organisation." } });
  });
});
