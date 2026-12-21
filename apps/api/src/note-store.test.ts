import { describe, expect, it } from "vitest";
import type { AuditActor } from "./audit.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { createNoteStore } from "./note-store.js";

const REQUEST_ID = "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const AVERY: AuditActor = { kind: "person", personId: 3 };
const WRITERS = ["handler", "adjuster", "manager"] as const;

const ROW = {
  id: 12,
  claimId: 4,
  body: "Made-up correction: the photos are promised by Monday.",
  authorId: 4,
  author: "Morgan Example",
  createdAt: "2026-12-20T16:00:00.000Z",
  corrects: { id: 11, author: "Avery Example", createdAt: "2026-12-20T15:00:00.000Z" },
  corrected: false,
};

type Asked = { sql: string; values: unknown[] | undefined; inside: boolean };

/** A store whose questions answer `answer`, noting each with whether it ran inside the transaction, and how it ended. */
function storeOf(answer: (sql: string, call: number) => unknown[] | Error) {
  const asked: Asked[] = [];
  const ends: string[] = [];
  const settings: unknown[][] = [];
  const ask =
    (inside: boolean): Query =>
    async (sql, values) => {
      asked.push({ sql, values, inside });
      const rows = answer(sql, asked.length);
      if (rows instanceof Error) throw rows;
      return { rows };
    };
  const transaction: Transaction = async (work) => {
    const inside = ask(true);
    const withSettings: Query = async (sql, values) => {
      if (sql.includes("set_config(")) {
        settings.push(values ?? []);
        return { rows: [] };
      }
      return inside(sql, values);
    };
    try {
      const result = await work(withSettings);
      ends.push("commit");
      return result;
    } catch (error) {
      ends.push("rollback");
      throw error;
    }
  };
  return { store: createNoteStore(ask(false), transaction, () => REQUEST_ID), asked, ends, settings };
}

describe("the reads", () => {
  it("list the notes of one claim of the organisation, newest first, below the cursor, with the people and corrected note found inside it", async () => {
    const { store, asked } = storeOf(() => [ROW]);
    expect(await store.list(1, 4, 20, 21)).toEqual([ROW]);
    const sql = asked[0]?.sql ?? "";
    expect(asked[0]?.values).toEqual([1, 4, 20, 21]);
    expect(sql).toContain("WHERE claim_notes.tenant_id = $1 AND claim_notes.claim_id = $2 AND ($3::int IS NULL OR claim_notes.id < $3::int)");
    expect(sql).toContain("ORDER BY claim_notes.id DESC");
    expect(sql).toContain("LIMIT $4");
    expect(sql).toContain("authors.tenant_id = claim_notes.tenant_id AND authors.id = claim_notes.author_id");
    expect(sql).toContain("corrected_notes.tenant_id = claim_notes.tenant_id AND corrected_notes.claim_id = claim_notes.claim_id");
    expect(sql).toContain("corrected_notes.id = claim_notes.corrects_id");
    expect(sql).toContain("corrected_authors.tenant_id = corrected_notes.tenant_id AND corrected_authors.id = corrected_notes.author_id");
    expect(sql).toContain("later.tenant_id = claim_notes.tenant_id AND later.claim_id = claim_notes.claim_id AND later.corrects_id = claim_notes.id");
    // People are named, never by email.
    expect(sql).not.toContain("email");
  });

  it("find one note only on that claim of that organisation", async () => {
    const { store, asked } = storeOf(() => []);
    expect(await store.find(1, 4, 12)).toBeUndefined();
    expect(asked[0]?.values).toEqual([1, 4, 12]);
    expect(asked[0]?.sql).toContain("WHERE claim_notes.tenant_id = $1 AND claim_notes.claim_id = $2 AND claim_notes.id = $3");
  });

  it("refuse a row of another shape", async () => {
    const { store } = storeOf(() => [{ ...ROW, corrected: "no" }]);
    await expect(store.list(1, 4, null, 21)).rejects.toThrow();
    const { store: other } = storeOf(() => [{ ...ROW, corrects: { id: "11" } }]);
    await expect(other.find(1, 4, 12)).rejects.toThrow();
  });
});

describe("the add", () => {
  it("adds inside the organisation and claim, by the person with these roles, then reads the answer on the same connection", async () => {
    const { store, asked, ends, settings } = storeOf((sql) => (sql.includes("INSERT INTO") ? [{ id: 12 }] : [ROW]));
    const added = await store.add(1, 4, { body: ROW.body, correctsId: 11 }, "  Morgan@Example.com ", WRITERS, AVERY);
    expect(added).toEqual(ROW);
    expect(ends).toEqual(["commit"]);
    expect(settings).toEqual([["person", "3", REQUEST_ID]]);
    const [insert, read] = asked;
    expect([insert?.inside, read?.inside]).toEqual([true, true]);
    // The email is bound trimmed and in lower case, as the lookup of the membership reads it.
    expect(insert?.values).toEqual([1, 4, ROW.body, 11, "morgan@example.com", WRITERS]);
    expect(read?.values).toEqual([1, 4, 12]);
  });

  it("names only the five granted columns, finds the author by tenant, email and role, and the corrected note by tenant and claim", async () => {
    const { store, asked } = storeOf(() => []);
    await store.add(1, 4, { body: "Made-up.", correctsId: null }, "avery@example.com", WRITERS, AVERY);
    const sql = asked[0]?.sql ?? "";
    expect(sql).toContain("INSERT INTO claim_notes (tenant_id, claim_id, author_id, body, corrects_id)");
    expect(sql).toContain("JOIN people AS authors ON authors.tenant_id = claims.tenant_id AND authors.email = $5 AND authors.role = ANY($6::text[])");
    expect(sql).toContain("WHERE claims.tenant_id = $1 AND claims.id = $2");
    expect(sql).toContain("earlier.tenant_id = $1 AND earlier.claim_id = $2 AND earlier.id = $4::int");
    expect(sql).not.toMatch(/created_at|UPDATE|DELETE|audit_log/);
  });

  it("gives nothing, and reads nothing more, when nothing was added", async () => {
    const { store, asked, ends } = storeOf(() => []);
    expect(await store.add(1, 4, { body: "Made-up.", correctsId: 99 }, "avery@example.com", WRITERS, AVERY)).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(ends).toEqual(["commit"]);
  });

  it("undoes the add when the read of its answer fails", async () => {
    const { store, ends } = storeOf((sql) => (sql.includes("INSERT INTO") ? [{ id: 12 }] : new Error("made up")));
    await expect(store.add(1, 4, { body: "Made-up.", correctsId: null }, "avery@example.com", WRITERS, AVERY)).rejects.toThrow("made up");
    expect(ends).toEqual(["rollback"]);
  });

  it("never writes the history: the trigger records the note", async () => {
    const { store, asked } = storeOf((sql) => (sql.includes("INSERT INTO") ? [{ id: 12 }] : [ROW]));
    await store.list(1, 4, null, 21);
    await store.find(1, 4, 12);
    await store.add(1, 4, { body: "Made-up.", correctsId: null }, "avery@example.com", WRITERS, AVERY);
    for (const { sql } of asked) expect(sql).not.toContain("audit_log");
  });
});
