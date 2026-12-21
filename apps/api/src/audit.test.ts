import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_FIELDS, auditedWrite, ENTITY_TYPES } from "./audit.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";

const MIGRATION = readFileSync(new URL("../migrations/0010_audit_log.sql", import.meta.url), "utf8");

/** Each call of a function in the text, with what stands between its parentheses. */
function callsOf(name: string, text: string): string[] {
  const calls: string[] = [];
  let at = text.indexOf(`${name}(`);
  while (at >= 0) {
    const start = at + name.length + 1;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < text.length) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")") depth -= 1;
      end += 1;
    }
    calls.push(text.slice(start, end - 1));
    at = text.indexOf(`${name}(`, end);
  }
  return calls;
}

/** The keys of a jsonb_build_object call: its quoted words, since no value is quoted text. */
const keysOf = (call: string) => [...call.matchAll(/'(\w+)'/g)].map((match) => match[1]);

/** The text of each function of the migration, by name. */
const functions = Object.fromEntries(
  [...MIGRATION.matchAll(/CREATE FUNCTION public\.(\w+)\(([^)]*)\)[\s\S]*?\$\$;/g)].map((match) => [match[1], match[0]]),
);

describe("the fields of the history", () => {
  it("are exactly these, per action", () => {
    expect(AUDIT_FIELDS).toEqual({
      "claim.filed": ["policyId", "status", "description", "amountCents", "reportedOn", "channel", "filedById"],
      "claim.decided": ["status", "decisionNote", "decidedOn", "decidedById"],
      "claim.owner_changed": ["ownerId"],
      "document.uploaded": ["fileName", "contentType", "sizeBytes", "uploadedById"],
      "claim.recorded": ["status", "decisionNote", "decidedOn", "decidedById", "ownerId"],
      "document.recorded": ["fileName", "contentType", "sizeBytes", "uploadedById"],
    });
    expect(Object.keys(AUDIT_FIELDS)).toEqual([...AUDIT_ACTIONS]);
    expect(ENTITY_TYPES).toEqual(["claim", "document"]);
  });

  it("name no email, no name of a person and no key of a file", () => {
    for (const key of Object.values(AUDIT_FIELDS).flat()) {
      expect(key).not.toMatch(/email|key|storage/i);
      if (/name$/i.test(key)) expect(key).toBe("fileName");
    }
  });

  it("are what the migration builds for each action, and nothing else", () => {
    const keys = callsOf("jsonb_build_object", MIGRATION).map((call) => keysOf(call));
    expect(keys).toEqual(
      [
        // The copy of the owner history, old and new.
        AUDIT_FIELDS["claim.owner_changed"],
        AUDIT_FIELDS["claim.owner_changed"],
        // The state of each claim and each document when the history begins.
        AUDIT_FIELDS["claim.recorded"],
        AUDIT_FIELDS["document.recorded"],
        // The triggers: a filing, a decision old and new, a change of owner old and new, an upload.
        AUDIT_FIELDS["claim.filed"],
        AUDIT_FIELDS["claim.decided"],
        AUDIT_FIELDS["claim.decided"],
        AUDIT_FIELDS["claim.owner_changed"],
        AUDIT_FIELDS["claim.owner_changed"],
        AUDIT_FIELDS["document.uploaded"],
      ].map((list) => [...list]),
    );
  });

  it("are never a whole row, so a later column never slips in", () => {
    expect(MIGRATION).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
  });
});

describe("the functions of the history", () => {
  const names = ["audit_write", "audit_claim_insert", "audit_claim_update", "audit_document_insert"];

  it("are these four", () => {
    expect(Object.keys(functions).toSorted()).toEqual(names.toSorted());
  });

  it.each(names)("%s runs as its owner with a fixed search path, names every table with its schema, and nobody else may call it", (name) => {
    const text = functions[name] ?? "";
    expect(text).toContain("SECURITY DEFINER");
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    for (const [, table] of text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)) expect(table).toMatch(/^public\./);
    expect(MIGRATION).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC;`));
  });

  it("write after each change of a claim or a document, one row per changed row", () => {
    expect(MIGRATION).toContain('CREATE TRIGGER "audit_claims_insert" AFTER INSERT ON "claims" FOR EACH ROW EXECUTE FUNCTION public.audit_claim_insert();');
    expect(MIGRATION).toContain(
      'CREATE TRIGGER "audit_claims_update" AFTER UPDATE ON "claims" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.audit_claim_update();',
    );
    expect(MIGRATION).toContain('CREATE TRIGGER "audit_documents_insert" AFTER INSERT ON "documents" FOR EACH ROW EXECUTE FUNCTION public.audit_document_insert();');
  });

  it("lock the tables before the copy, and record the start before the triggers exist", () => {
    const at = (text: string) => MIGRATION.indexOf(text);
    expect(at('LOCK TABLE "claims", "documents", "claim_assignments" IN SHARE ROW EXCLUSIVE MODE;')).toBeGreaterThan(0);
    expect(at("LOCK TABLE")).toBeLessThan(at('FROM "claim_assignments"'));
    expect(at('FROM "claim_assignments"')).toBeLessThan(at('INSERT INTO "audit_log_start"'));
    expect(at('INSERT INTO "audit_log_start"')).toBeLessThan(at("CREATE TRIGGER"));
    expect(MIGRATION).toContain("clock_timestamp()");
  });
});

describe("auditedWrite", () => {
  /** A transaction on one made-up connection, which notes every statement and whether the work was kept. */
  function fakeTransaction() {
    const said: { client: number; sql: string; values: unknown[] | undefined }[] = [];
    const ends: string[] = [];
    let clients = 0;
    const transaction: Transaction = async (work) => {
      clients += 1;
      const client = clients;
      const query: Query = async (sql, values) => {
        said.push({ client, sql, values });
        return { rows: [{ id: 7 }] };
      };
      const result = await work(query);
      ends.push("commit");
      return result;
    };
    return { said, ends, transaction };
  }

  it("names the person and the request first, then writes, on the same connection in one transaction", async () => {
    const { said, ends, transaction } = fakeTransaction();
    const answer = await auditedWrite(transaction, { kind: "person", personId: 3 }, "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", "UPDATE made_up SET x = $1", ["made-up"]);
    expect(answer.rows).toEqual([{ id: 7 }]);
    expect(said).toEqual([
      {
        client: 1,
        sql: "SELECT set_config('rainy_day.actor_type', $1, true), set_config('rainy_day.actor_id', $2, true), set_config('rainy_day.request_id', $3, true)",
        values: ["person", "3", "0b8f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"],
      },
      { client: 1, sql: "UPDATE made_up SET x = $1", values: ["made-up"] },
    ]);
    expect(ends).toEqual(["commit"]);
  });

  it("names the system without an id, and no request outside one", async () => {
    const { said, transaction } = fakeTransaction();
    await auditedWrite(transaction, { kind: "system" }, undefined, "UPDATE made_up SET x = 1", []);
    expect(said[0]?.values).toEqual(["system", "", ""]);
  });

  it("never puts a value into the text of a statement", async () => {
    const { said, transaction } = fakeTransaction();
    await auditedWrite(transaction, { kind: "person", personId: 987 }, "made-up-request", "UPDATE made_up SET x = 1", []);
    expect(said.map(({ sql }) => sql).join()).not.toMatch(/987|made-up-request/);
  });
});
