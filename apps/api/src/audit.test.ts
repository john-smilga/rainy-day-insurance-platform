import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_FIELDS, auditedWrite, ENTITY_TYPES } from "./audit.js";
import type { Transaction } from "./database.js";
import type { Query } from "./fill-database.js";
import { CONDITION_MOVES } from "./conditions.js";
import { EVENT_VERSION, eventV1 } from "./events/event.js";
import { COVER } from "./made-up-data.js";
import { STAGE_MOVES } from "./stages.js";

const MIGRATION = readFileSync(new URL("../migrations/0010_audit_log.sql", import.meta.url), "utf8");
const CLAIM_FILE = readFileSync(new URL("../migrations/0011_claim_file.sql", import.meta.url), "utf8");
const CLAIM_STAGES = readFileSync(new URL("../migrations/0012_claim_stages.sql", import.meta.url), "utf8");
const CLAIM_CONDITIONS = readFileSync(new URL("../migrations/0013_claim_conditions.sql", import.meta.url), "utf8");
const CONDITION_LIBRARY = readFileSync(new URL("../migrations/0014_condition_library.sql", import.meta.url), "utf8");
const CONDITION_EVIDENCE = readFileSync(new URL("../migrations/0015_condition_evidence.sql", import.meta.url), "utf8");
const CLAIM_NOTES = readFileSync(new URL("../migrations/0017_claim_notes.sql", import.meta.url), "utf8");
const EVENT_OUTBOX = readFileSync(new URL("../migrations/0018_event_outbox.sql", import.meta.url), "utf8");

/** The keys of a filing in 0010, before the incident facts. */
const FILED_IN_0010 = ["policyId", "status", "description", "amountCents", "reportedOn", "channel", "filedById"];

/** The keys of a new condition in 0013, before the library. */
const ADDED_IN_0013 = ["title", "reason", "blocking", "status", "ownerId", "dueOn"];

/** The keys of the state of a claim in 0010, before the stage. */
const RECORDED_IN_0010 = ["status", "decisionNote", "decidedOn", "decidedById", "ownerId"];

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

/** The text of each function of a migration, by name, made or replaced. */
const functionsOf = (text: string) =>
  Object.fromEntries([...text.matchAll(/CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)\(([^)]*)\)[\s\S]*?\$\$;/g)].map((match) => [match[1], match[0]]));

const functions = functionsOf(MIGRATION);

describe("the fields of the history", () => {
  it("are exactly these, per action", () => {
    expect(AUDIT_FIELDS).toEqual({
      "claim.filed": ["policyId", "status", "description", "amountCents", "reportedOn", "channel", "filedById", "incidentOn", "incidentPlace", "cause"],
      "claim.decided": ["status", "decisionNote", "decidedOn", "decidedById"],
      "claim.owner_changed": ["ownerId"],
      "document.uploaded": ["fileName", "contentType", "sizeBytes", "uploadedById"],
      "claim.recorded": ["status", "decisionNote", "decidedOn", "decidedById", "ownerId", "stage"],
      "document.recorded": ["fileName", "contentType", "sizeBytes", "uploadedById"],
      "claim.details_changed": ["incidentOn", "incidentPlace", "cause"],
      "claim.stage_changed": ["stage"],
      "condition.added": ["title", "reason", "blocking", "status", "ownerId", "dueOn", "templateId"],
      "condition.status_changed": ["title", "status", "statusNote"],
      "condition.details_changed": ["title", "ownerId", "dueOn"],
      "template.added": ["title", "reason", "blocking", "dueInDays", "active"],
      "template.changed": ["title", "reason", "blocking", "dueInDays", "active"],
      "condition.document_linked": ["linkId", "title", "documentId", "fileName"],
      "condition.document_unlinked": ["linkId", "title", "documentId", "fileName"],
      "note.added": ["correctsId", "bodySha256"],
    });
    expect(Object.keys(AUDIT_FIELDS)).toEqual([...AUDIT_ACTIONS]);
    expect(AUDIT_ACTIONS).toEqual([
      "claim.filed",
      "claim.decided",
      "claim.owner_changed",
      "document.uploaded",
      "claim.recorded",
      "document.recorded",
      "claim.details_changed",
      "claim.stage_changed",
      "condition.added",
      "condition.status_changed",
      "condition.details_changed",
      "template.added",
      "template.changed",
      "condition.document_linked",
      "condition.document_unlinked",
      "note.added",
    ]);
    expect(ENTITY_TYPES).toEqual(["claim", "document", "condition", "template", "note"]);
  });

  it("name no email, no name of a person and no key of a file", () => {
    for (const key of Object.values(AUDIT_FIELDS).flat()) {
      expect(key).not.toMatch(/email|key|storage/i);
      if (/name$/i.test(key)) expect(key).toBe("fileName");
    }
  });

  it("are what 0010 builds for each action, and nothing else, with the seven keys a filing had then", () => {
    const keys = callsOf("jsonb_build_object", MIGRATION).map((call) => keysOf(call));
    expect(keys).toEqual(
      [
        // The copy of the owner history, old and new.
        AUDIT_FIELDS["claim.owner_changed"],
        AUDIT_FIELDS["claim.owner_changed"],
        // The state of each claim and each document when the history begins.
        RECORDED_IN_0010,
        AUDIT_FIELDS["document.recorded"],
        // The triggers: a filing, a decision old and new, a change of owner old and new, an upload.
        FILED_IN_0010,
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

describe("the claim file migration", () => {
  const replaced = functionsOf(CLAIM_FILE);
  const at = (text: string) => CLAIM_FILE.indexOf(text);

  it("makes two functions and replaces two of the history", () => {
    expect(Object.keys(replaced).toSorted()).toEqual(["audit_claim_insert", "audit_claim_update", "claim_deadlines", "claim_details_version"]);
    expect(CLAIM_FILE).toMatch(/CREATE OR REPLACE FUNCTION public\.audit_claim_insert\(\)/);
    expect(CLAIM_FILE).toMatch(/CREATE OR REPLACE FUNCTION public\.audit_claim_update\(\)/);
  });

  it.each(["audit_claim_insert", "audit_claim_update"])("keeps %s running as its owner with a fixed search path, schema names and no caller", (name) => {
    const text = replaced[name] ?? "";
    expect(text).toContain("SECURITY DEFINER");
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    for (const [, table] of text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)) expect(table).toMatch(/^public\./);
    expect(text).toContain("public.audit_write(");
    expect(CLAIM_FILE).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
  });

  it.each(["claim_deadlines", "claim_details_version"])("gives %s a fixed search path, schema names and no caller, without running as its owner", (name) => {
    const text = replaced[name] ?? "";
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    expect(text).not.toContain("SECURITY DEFINER");
    for (const [, table] of text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)) expect(table).toMatch(/^(public\.|assign_days)/);
    expect(CLAIM_FILE).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
  });

  it("lets the cover of a policy be only both values or neither, never one of them alone", () => {
    const cover = CLAIM_FILE.match(/ADD CONSTRAINT "policies_cover" CHECK \((.*)\);--> statement-breakpoint/)?.[1] ?? "";
    // A comparison with an empty value is unknown, which a check lets through, so the pair says NOT NULL itself.
    const [neither, both] = cover.split(" OR ");
    expect(neither).toBe('("policies"."cover_limit_cents" IS NULL AND "policies"."deductible_cents" IS NULL)');
    expect(both).toMatch(/^\("policies"\."cover_limit_cents" IS NOT NULL AND "policies"\."deductible_cents" IS NOT NULL AND /);
  });

  it("files with the keys of a filing today, in order", () => {
    const calls = callsOf("jsonb_build_object", replaced.audit_claim_insert ?? "");
    expect(calls.map((call) => keysOf(call))).toEqual([[...AUDIT_FIELDS["claim.filed"]]]);
  });

  it("keeps the decision and the change of owner of 0010, and adds a change of the facts with only their keys", () => {
    const calls = callsOf("jsonb_build_object", replaced.audit_claim_update ?? "").map((call) => keysOf(call));
    const before = callsOf("jsonb_build_object", functions.audit_claim_update ?? "").map((call) => keysOf(call));
    expect(calls.slice(0, 4)).toEqual(before);
    const facts = calls.slice(4).flat();
    for (const key of facts) expect(AUDIT_FIELDS["claim.details_changed"]).toContain(key);
    expect(new Set(facts)).toEqual(new Set(AUDIT_FIELDS["claim.details_changed"]));
    expect(replaced.audit_claim_update).toContain("'claim.details_changed'");
  });

  it("never builds a whole row", () => {
    expect(CLAIM_FILE).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
  });

  it("changes the table before every function, so its lock holds them all", () => {
    expect(at('ALTER TABLE "claims"')).toBe(0);
    expect(at("CREATE FUNCTION")).toBeGreaterThan(CLAIM_FILE.lastIndexOf('ALTER TABLE "claims"'));
    expect(at('UPDATE "claims" SET "assign_by"')).toBeLessThan(at("CREATE TRIGGER"));
    expect(at('UPDATE "policies"')).toBeLessThan(at("CREATE TRIGGER"));
  });

  it("sets the deadlines before each insert and the version before each update, row by row", () => {
    expect(CLAIM_FILE).toContain('CREATE TRIGGER "claims_deadlines" BEFORE INSERT ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_deadlines();');
    expect(CLAIM_FILE).toContain('CREATE TRIGGER "claims_details_version" BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_details_version();');
    expect(CLAIM_FILE).not.toMatch(/INSERT INTO "?audit_log/);
  });

  it("gives policies that are already there the cover of the seed", () => {
    for (const [product, { coverLimitCents, deductibleCents }] of Object.entries(COVER)) {
      expect(CLAIM_FILE).toContain(`WHEN '${product}' THEN ${coverLimitCents} `);
      expect(CLAIM_FILE).toMatch(new RegExp(`WHEN '${product}' THEN ${deductibleCents}( |\n)`));
    }
  });
});

describe("the claim stages migration", () => {
  const made = functionsOf(CLAIM_STAGES);
  const claimFile = functionsOf(CLAIM_FILE);
  const at = (text: string) => CLAIM_STAGES.indexOf(text);
  const stageFunction = made.claim_stage ?? "";

  it("makes the stage function and replaces the update function of the history", () => {
    expect(Object.keys(made).toSorted()).toEqual(["audit_claim_update", "claim_stage"]);
    expect(CLAIM_STAGES).toMatch(/CREATE OR REPLACE FUNCTION public\.audit_claim_update\(\)/);
    expect(CLAIM_STAGES).toMatch(/CREATE FUNCTION public\.claim_stage\(\)/);
  });

  it("keeps the update function of the history running as its owner with a fixed search path, schema names and no caller", () => {
    const text = made.audit_claim_update ?? "";
    expect(text).toContain("SECURITY DEFINER");
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    for (const [, table] of text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)) expect(table).toMatch(/^public\./);
    expect(text).toContain("public.audit_write(");
    expect(CLAIM_STAGES).toMatch(/REVOKE EXECUTE ON FUNCTION public\.audit_claim_update\(\) FROM PUBLIC;/);
  });

  it("keeps the three blocks of 0011, and adds a move of the stage with only its key", () => {
    const calls = callsOf("jsonb_build_object", made.audit_claim_update ?? "").map((call) => keysOf(call));
    const before = callsOf("jsonb_build_object", claimFile.audit_claim_update ?? "").map((call) => keysOf(call));
    expect(calls.slice(0, before.length)).toEqual(before);
    expect(calls.slice(before.length)).toEqual([[...AUDIT_FIELDS["claim.stage_changed"]], [...AUDIT_FIELDS["claim.stage_changed"]]]);
    expect(made.audit_claim_update).toContain("'claim.stage_changed'");
    const blocks = (text: string) => text.slice(text.indexOf("BEGIN"), text.indexOf("  IF OLD.stage"));
    expect(blocks(made.audit_claim_update ?? "")).toBe((claimFile.audit_claim_update ?? "").slice((claimFile.audit_claim_update ?? "").indexOf("BEGIN"), (claimFile.audit_claim_update ?? "").indexOf("  RETURN NULL;")));
  });

  it("gives the stage function a fixed search path and no caller, without running as its owner", () => {
    expect(stageFunction).toContain("SET search_path = pg_catalog, pg_temp");
    expect(stageFunction).not.toContain("SECURITY DEFINER");
    expect(CLAIM_STAGES).toMatch(/REVOKE EXECUTE ON FUNCTION public\.claim_stage\(\) FROM PUBLIC;/);
    expect(CLAIM_STAGES).toContain('CREATE TRIGGER "claims_stage" BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_stage();');
  });

  it("holds the moves of STAGE_MOVES, in order, each with the status it needs", () => {
    const moves = [...stageFunction.matchAll(/\('(\w+)', '(\w+)', (?:NULL::text|'(\w+)')\)/g)].map(([, from, to, status]) => ({ from, to, status: status ?? null }));
    expect(moves).toEqual(STAGE_MOVES.map(({ from, to, status }) => ({ from, to, status })));
  });

  it("refuses any change of a decision, its status, note, day or decider, and compares a move's status with the one before the update", () => {
    const guard = stageFunction.slice(stageFunction.indexOf("IF OLD.status IN ('approved', 'rejected')"), stageFunction.indexOf("END IF;"));
    for (const column of ["status", "decision_note", "decided_on", "decided_by"]) expect(guard).toContain(`NEW.${column} IS DISTINCT FROM OLD.${column}`);
    expect(guard).toMatch(/\) THEN\s+RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'claims: a decision cannot change';\s+$/);
    expect(stageFunction).toContain("moves.needed_status = OLD.status");
    expect(stageFunction).not.toMatch(/needed_status = NEW\.status/);
    expect(stageFunction).toContain("moves.from_stage = OLD.stage AND moves.to_stage = NEW.stage");
    expect(stageFunction).toMatch(/OLD\.status IN \('open', 'in review'\) AND NEW\.status IN \('approved', 'rejected'\) THEN\s+NEW\.stage := 'decided';/);
  });

  it("fills the stage and adds the fit check before the trigger, and changes the table before every function", () => {
    expect(at('ALTER TABLE "claims" ADD COLUMN "stage"')).toBe(0);
    expect(at('UPDATE "claims" SET "stage"')).toBeLessThan(at('ADD CONSTRAINT "claims_stage_status"'));
    expect(at('ADD CONSTRAINT "claims_stage_status"')).toBeLessThan(at("CREATE TRIGGER"));
    expect(at("CREATE FUNCTION")).toBeGreaterThan(CLAIM_STAGES.lastIndexOf('ALTER TABLE "claims"'));
    expect(at("CREATE OR REPLACE FUNCTION")).toBeGreaterThan(at("CREATE TRIGGER"));
  });

  it("writes no history itself and never builds a whole row", () => {
    expect(CLAIM_STAGES).not.toMatch(/INSERT INTO "?audit_log/);
    expect(CLAIM_STAGES).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
  });
});

describe("the claim conditions migration", () => {
  const made = functionsOf(CLAIM_CONDITIONS);
  const guard = made.claim_condition_guard ?? "";
  const approval = made.claim_approval_guard ?? "";
  const tablesOf = (text: string) => [...text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)].map(([, table]) => table);

  it("makes the two guards and the two functions of the history, and replaces none", () => {
    expect(Object.keys(made).toSorted()).toEqual(["audit_condition_insert", "audit_condition_update", "claim_approval_guard", "claim_condition_guard"]);
    expect(CLAIM_CONDITIONS).not.toContain("CREATE OR REPLACE");
  });

  it.each(["audit_condition_insert", "audit_condition_update", "claim_approval_guard"])(
    "runs %s as its owner with a fixed search path, schema names and no caller",
    (name) => {
      const text = made[name] ?? "";
      expect(text).toContain("SECURITY DEFINER");
      expect(text).toContain("SET search_path = pg_catalog, pg_temp");
      for (const table of tablesOf(text)) expect(table).toMatch(/^public\./);
      expect(CLAIM_CONDITIONS).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
    },
  );

  it("runs the guard of the conditions as the caller, with a fixed search path, schema names and no caller", () => {
    expect(guard).toContain("SET search_path = pg_catalog, pg_temp");
    expect(guard).not.toContain("SECURITY DEFINER");
    for (const table of tablesOf(guard)) expect(table).toMatch(/^(public\.|claim_status$)/);
    expect(CLAIM_CONDITIONS).toMatch(/REVOKE EXECUTE ON FUNCTION public\.claim_condition_guard\(\) FROM PUBLIC;/);
  });

  it("adds a condition with the keys of its history, and a move or a change of owner and due day with theirs", () => {
    const added = callsOf("jsonb_build_object", made.audit_condition_insert ?? "").map((call) => keysOf(call));
    expect(added).toEqual([ADDED_IN_0013]);
    const updated = callsOf("jsonb_build_object", made.audit_condition_update ?? "").map((call) => keysOf(call));
    expect(updated.slice(0, 2)).toEqual([[...AUDIT_FIELDS["condition.status_changed"]], [...AUDIT_FIELDS["condition.status_changed"]]]);
    const details = updated.slice(2);
    expect(details.slice(0, 2)).toEqual([["title"], ["title"]]);
    expect(new Set(details.flat())).toEqual(new Set(AUDIT_FIELDS["condition.details_changed"]));
    expect(made.audit_condition_insert).toContain("'condition.added', 'condition'");
    expect(made.audit_condition_update).toContain("'condition.status_changed', 'condition'");
    expect(made.audit_condition_update).toContain("'condition.details_changed', 'condition'");
  });

  it("holds the moves of CONDITION_MOVES, in order", () => {
    const list = guard.slice(guard.indexOf("FROM (VALUES"), guard.indexOf(") AS moves"));
    const moves = [...list.matchAll(/\('(\w+)', '(\w+)'\)/g)].map(([, from, to]) => ({ from, to }));
    expect(moves).toEqual(CONDITION_MOVES.map(({ from, to }) => ({ from, to })));
  });

  it("locks the claim for share before any other rule, and refuses a decided claim", () => {
    const at = (text: string) => guard.indexOf(text);
    expect(at("FOR SHARE")).toBeGreaterThan(0);
    for (const rule of ["claim_conditions_starts_open", "claim_conditions_fixed", "claim_conditions_one_change", "claim_conditions_move", "claim_conditions_note"]) {
      expect(at("FOR SHARE")).toBeLessThan(at(rule));
    }
    expect(at("FOR SHARE")).toBeLessThan(at("claim_conditions_claim_undecided"));
    expect(guard).toContain("claim_status IN ('approved', 'rejected')");
  });

  it("names the id among the fixed columns, and refuses a move together with a change of the owner or due day", () => {
    const fixed = guard.slice(guard.indexOf("IF (NEW.id"), guard.indexOf("claim_conditions_fixed"));
    for (const column of ["id", "tenant_id", "claim_id", "title", "reason", "blocking", "created_by", "created_at"]) {
      expect(fixed).toContain(`NEW.${column}`);
      expect(fixed).toContain(`OLD.${column}`);
    }
    expect(guard).toMatch(/NEW\.status IS DISTINCT FROM OLD\.status AND \(NEW\.owner_id, NEW\.due_on\) IS DISTINCT FROM \(OLD\.owner_id, OLD\.due_on\) THEN\s+RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_conditions_one_change'/);
    expect(guard).toContain("NEW.version := OLD.version + 1;");
    expect(guard).toContain("NEW.version := 1;");
  });

  it("refuses an approval from an undecided claim while a blocking condition is open or received", () => {
    expect(approval).toContain("OLD.status IN ('open', 'in review') AND NEW.status = 'approved'");
    expect(approval).toContain("claim_conditions.blocking AND claim_conditions.status IN ('open', 'received')");
    expect(approval).toContain("CONSTRAINT = 'claims_conditions_cleared'");
    expect(CLAIM_CONDITIONS).toContain('CREATE TRIGGER "claims_approval_guard" BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_approval_guard();');
  });

  it("guards every write of a condition and writes the history after each, one row per changed row", () => {
    expect(CLAIM_CONDITIONS).toContain('CREATE TRIGGER "claim_conditions_guard" BEFORE INSERT OR UPDATE ON "claim_conditions" FOR EACH ROW EXECUTE FUNCTION public.claim_condition_guard();');
    expect(CLAIM_CONDITIONS).toContain(
      'CREATE TRIGGER "audit_claim_conditions_insert" AFTER INSERT ON "claim_conditions" FOR EACH ROW EXECUTE FUNCTION public.audit_condition_insert();',
    );
    expect(CLAIM_CONDITIONS).toContain(
      'CREATE TRIGGER "audit_claim_conditions_update" AFTER UPDATE ON "claim_conditions" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.audit_condition_update();',
    );
  });

  it("writes no history itself and never builds a whole row", () => {
    expect(CLAIM_CONDITIONS).not.toMatch(/INSERT INTO "?audit_log/);
    expect(CLAIM_CONDITIONS).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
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

describe("the condition library migration", () => {
  const made = functionsOf(CONDITION_LIBRARY);
  const guard = made.claim_condition_guard ?? "";
  const version = made.condition_template_version ?? "";
  const tablesOf = (text: string) => [...text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN)\s+([\w.]+)/g)].map(([, table]) => table);
  const replaced = ["audit_condition_insert", "claim_condition_guard"];

  it("makes the version and the two functions of the library's history, and replaces the adding and the guard of a condition", () => {
    expect(Object.keys(made).toSorted()).toEqual(["audit_condition_insert", "audit_condition_template_insert", "audit_condition_template_update", "claim_condition_guard", "condition_template_version"]);
    for (const name of replaced) expect(CONDITION_LIBRARY).toContain(`CREATE OR REPLACE FUNCTION public.${name}()`);
    for (const name of ["condition_template_version", "audit_condition_template_insert", "audit_condition_template_update"]) {
      expect(CONDITION_LIBRARY).toContain(`CREATE FUNCTION public.${name}()`);
    }
  });

  it.each(["audit_condition_template_insert", "audit_condition_template_update", "audit_condition_insert"])(
    "runs %s as its owner with a fixed search path, schema names and no caller",
    (name) => {
      const text = made[name] ?? "";
      expect(text).toContain("SECURITY DEFINER");
      expect(text).toContain("SET search_path = pg_catalog, pg_temp");
      for (const table of tablesOf(text)) expect(table).toMatch(/^public\./);
      expect(CONDITION_LIBRARY).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
    },
  );

  it.each(["condition_template_version", "claim_condition_guard"])("runs %s as the caller, with a fixed search path and no caller", (name) => {
    const text = made[name] ?? "";
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    expect(text).not.toContain("SECURITY DEFINER");
    expect(CONDITION_LIBRARY).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
  });

  it("writes the keys of the library's history, its title always in a change, for no claim", () => {
    const added = callsOf("jsonb_build_object", made.audit_condition_template_insert ?? "").map((call) => keysOf(call));
    expect(added).toEqual([[...AUDIT_FIELDS["template.added"]]]);
    const changed = callsOf("jsonb_build_object", made.audit_condition_template_update ?? "").map((call) => keysOf(call));
    expect(changed.slice(0, 2)).toEqual([["title"], ["title"]]);
    expect(new Set(changed.flat())).toEqual(new Set(AUDIT_FIELDS["template.changed"]));
    expect(made.audit_condition_template_insert).toContain("'template.added', 'template', NEW.id::text, NULL, NULL,");
    expect(made.audit_condition_template_update).toContain("'template.changed', 'template', NEW.id::text, NULL, old_data, new_data");
  });

  it("adds a condition with every key of its history now, the library entry included", () => {
    const added = callsOf("jsonb_build_object", made.audit_condition_insert ?? "").map((call) => keysOf(call));
    expect(added).toEqual([[...AUDIT_FIELDS["condition.added"]]]);
    expect(made.audit_condition_insert).toContain("'templateId', NEW.template_id");
  });

  it("keeps the guard of 0013, with the library entry among what never changes, and its moves those of CONDITION_MOVES", () => {
    const before = functionsOf(CLAIM_CONDITIONS).claim_condition_guard ?? "";
    const body = (text: string) => text.slice(text.indexOf("RETURNS trigger"));
    expect(body(guard)).toBe(
      body(before)
        .replace("NEW.created_by, NEW.created_at)", "NEW.created_by, NEW.created_at, NEW.template_id)")
        .replace("OLD.created_by, OLD.created_at)", "OLD.created_by, OLD.created_at, OLD.template_id)"),
    );
    const fixed = guard.slice(guard.indexOf("IF (NEW.id"), guard.indexOf("claim_conditions_fixed"));
    expect(fixed).toContain("NEW.template_id");
    expect(fixed).toContain("OLD.template_id");
    const list = guard.slice(guard.indexOf("FROM (VALUES"), guard.indexOf(") AS moves"));
    const moves = [...list.matchAll(/\('(\w+)', '(\w+)'\)/g)].map(([, from, to]) => ({ from, to }));
    expect(moves).toEqual(CONDITION_MOVES.map(({ from, to }) => ({ from, to })));
  });

  it("starts an entry at version 1, keeps its id, organisation and moment, and moves the version on a real change only", () => {
    expect(version).toContain("NEW.version := 1;");
    expect(version).toContain("(NEW.id, NEW.tenant_id, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.created_at)");
    expect(version).toContain("CONSTRAINT = 'condition_templates_fixed'");
    expect(version).toContain(
      "(NEW.title, NEW.reason, NEW.blocking, NEW.due_in_days, NEW.active) IS DISTINCT FROM (OLD.title, OLD.reason, OLD.blocking, OLD.due_in_days, OLD.active)",
    );
    expect(version).toContain("NEW.version := OLD.version + 1;");
    expect(version).toContain("NEW.version := OLD.version;");
  });

  it("runs the version before every write of an entry, and the history after, one row per changed row", () => {
    expect(CONDITION_LIBRARY).toContain(
      'CREATE TRIGGER "condition_templates_version" BEFORE INSERT OR UPDATE ON "condition_templates" FOR EACH ROW EXECUTE FUNCTION public.condition_template_version();',
    );
    expect(CONDITION_LIBRARY).toContain(
      'CREATE TRIGGER "audit_condition_templates_insert" AFTER INSERT ON "condition_templates" FOR EACH ROW EXECUTE FUNCTION public.audit_condition_template_insert();',
    );
    expect(CONDITION_LIBRARY).toContain(
      'CREATE TRIGGER "audit_condition_templates_update" AFTER UPDATE ON "condition_templates" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.audit_condition_template_update();',
    );
  });

  it("writes no rows and never builds a whole row", () => {
    expect(CONDITION_LIBRARY).not.toMatch(/INSERT INTO "?(audit_log|condition_templates)/);
    expect(CONDITION_LIBRARY).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
  });
});

describe("the condition evidence migration", () => {
  const made = functionsOf(CONDITION_EVIDENCE);
  const guard = made.condition_document_guard ?? "";
  const evidence = made.condition_document_evidence ?? "";
  const conditionGuard = made.claim_condition_guard ?? "";
  const tablesOf = (text: string) => [...text.matchAll(/(?<!DISTINCT )(?:FROM|INTO|JOIN|UPDATE)\s+([\w.]+)/g)].flatMap(([, table]) => table ?? []);
  const at = (text: string, part: string) => text.indexOf(part);

  it("makes the guard, the evidence step and the two functions of the history, and replaces the guard of a condition", () => {
    expect(Object.keys(made).toSorted()).toEqual([
      "audit_condition_document_insert",
      "audit_condition_document_update",
      "claim_condition_guard",
      "condition_document_evidence",
      "condition_document_guard",
    ]);
    expect(CONDITION_EVIDENCE).toContain("CREATE OR REPLACE FUNCTION public.claim_condition_guard()");
    for (const name of ["condition_document_guard", "condition_document_evidence", "audit_condition_document_insert", "audit_condition_document_update"]) {
      expect(CONDITION_EVIDENCE).toContain(`CREATE FUNCTION public.${name}()`);
    }
  });

  it.each(["audit_condition_document_insert", "audit_condition_document_update", "condition_document_evidence"])(
    "runs %s as its owner with a fixed search path, schema names and no caller",
    (name) => {
      const text = made[name] ?? "";
      expect(text).toContain("SECURITY DEFINER");
      expect(text).toContain("SET search_path = pg_catalog, pg_temp");
      for (const table of tablesOf(text).filter((table) => !/^(condition_title|document_name)$/.test(table))) expect(table).toMatch(/^public\./);
      expect(CONDITION_EVIDENCE).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
    },
  );

  it.each(["condition_document_guard", "claim_condition_guard"])("runs %s as the caller, with a fixed search path and no caller", (name) => {
    const text = made[name] ?? "";
    expect(text).toContain("SET search_path = pg_catalog, pg_temp");
    expect(text).not.toContain("SECURITY DEFINER");
    for (const table of tablesOf(text).filter((table) => !/^(condition_status|claim_status)$/.test(table))) expect(table).toMatch(/^public\./);
    expect(CONDITION_EVIDENCE).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\(\\) FROM PUBLIC;`));
  });

  it("locks the condition for update before the claim for share, before any other rule", () => {
    expect(at(guard, "FOR UPDATE")).toBeGreaterThan(0);
    expect(at(guard, "FOR UPDATE")).toBeLessThan(at(guard, "FOR SHARE"));
    expect(at(guard, "FROM public.claim_conditions")).toBeLessThan(at(guard, "FOR UPDATE"));
    expect(at(guard, "FROM public.claims")).toBeLessThan(at(guard, "FOR SHARE"));
    for (const rule of ["condition_documents_claim_undecided", "condition_documents_starts_linked", "condition_documents_limit", "condition_documents_fixed"]) {
      expect(at(guard, "FOR SHARE")).toBeLessThan(at(guard, rule));
    }
    expect(at(guard, "FOR UPDATE")).toBeLessThan(at(guard, "condition_documents_condition_open"));
    expect(guard).toContain("IF FOUND AND condition_status NOT IN ('open', 'received') THEN");
    expect(guard).toContain("IF claim_status IN ('approved', 'rejected') THEN");
  });

  it("skips a pair linked already, after the lock, then counts the live links of the condition, refusing the 21st", () => {
    const insert = guard.slice(at(guard, "IF TG_OP = 'INSERT'"), at(guard, "condition_documents_fixed"));
    expect(insert).toContain("NEW.linked_at := now();");
    const skip = insert.indexOf("RETURN NULL;");
    expect(skip).toBeGreaterThan(insert.indexOf("live.document_id = NEW.document_id AND live.unlinked_at IS NULL"));
    expect(skip).toBeLessThan(insert.indexOf("count(*)"));
    expect(insert).toContain("live.tenant_id = NEW.tenant_id AND live.condition_id = NEW.condition_id AND live.unlinked_at IS NULL\n    ) >= 20 THEN");
    expect(insert).toContain("CONSTRAINT = 'condition_documents_limit'");
  });

  it("lets a removal only name who removed the link, once, and sets its moment", () => {
    const update = guard.slice(at(guard, "condition_documents_limit"));
    for (const column of ["id", "tenant_id", "claim_id", "condition_id", "document_id", "linked_by", "linked_at"]) {
      expect(update).toContain(`NEW.${column}`);
      expect(update).toContain(`OLD.${column}`);
    }
    expect(update).toContain("OR OLD.unlinked_by IS NOT NULL OR NEW.unlinked_by IS NULL THEN");
    expect(update).toContain("NEW.unlinked_at := now();");
  });

  it("steps the evidence by one per row, moving only an open condition to received, and returns the row", () => {
    expect(evidence).toContain("SET evidence_count = claim_conditions.evidence_count + (CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE -1 END)");
    expect(evidence).toContain("status = CASE WHEN TG_OP = 'INSERT' AND claim_conditions.status = 'open' THEN 'received' ELSE claim_conditions.status END");
    expect(evidence).toContain("status_note = CASE WHEN TG_OP = 'INSERT' AND claim_conditions.status = 'open' THEN 'A document was linked.' ELSE claim_conditions.status_note END");
    expect(evidence).toContain("WHERE claim_conditions.tenant_id = NEW.tenant_id AND claim_conditions.claim_id = NEW.claim_id AND claim_conditions.id = NEW.condition_id;");
    expect(evidence).toContain("RETURN NEW;");
    expect(evidence).not.toContain("count(*)");
  });

  it("runs the guard, then the steps, before each row, and the history after", () => {
    const triggers = [...CONDITION_EVIDENCE.matchAll(/CREATE TRIGGER "(\w+)" (BEFORE|AFTER) ([A-Z ]+?) ON "condition_documents" FOR EACH ROW (WHEN \([^)]*\) )?EXECUTE FUNCTION public\.(\w+)\(\);/g)].map(
      ([, name, when, events, condition, fn]) => [name, when, events, condition?.trim() ?? null, fn],
    );
    const removal = "WHEN (OLD.unlinked_by IS DISTINCT FROM NEW.unlinked_by)";
    expect(triggers).toEqual([
      ["condition_documents_guard", "BEFORE", "INSERT OR UPDATE", null, "condition_document_guard"],
      ["audit_condition_documents_insert", "AFTER", "INSERT", null, "audit_condition_document_insert"],
      ["audit_condition_documents_update", "AFTER", "UPDATE", removal, "audit_condition_document_update"],
      ["condition_documents_step_insert", "BEFORE", "INSERT", null, "condition_document_evidence"],
      ["condition_documents_step_update", "BEFORE", "UPDATE", removal, "condition_document_evidence"],
    ]);
    // BEFORE triggers fire in the order of their names.
    const before = triggers.filter(([, when]) => when === "BEFORE").map(([name]) => String(name));
    expect(before.toSorted()).toEqual(["condition_documents_guard", "condition_documents_step_insert", "condition_documents_step_update"]);
    expect(before.toSorted()[0]).toBe("condition_documents_guard");
  });

  it("writes the keys of the history of a link and its removal, the link's id included", () => {
    for (const [name, action] of [
      ["audit_condition_document_insert", "condition.document_linked"],
      ["audit_condition_document_update", "condition.document_unlinked"],
    ] as const) {
      const text = made[name] ?? "";
      expect(callsOf("jsonb_build_object", text).map((call) => keysOf(call))).toEqual([[...AUDIT_FIELDS[action]]]);
      expect(text).toContain(`'${action}', 'condition', NEW.condition_id::text, NEW.claim_id, NULL,`);
      expect(text).toContain("'linkId', NEW.id");
    }
  });

  it("keeps the guard of 0014, with the evidence moving the version by one step, never with the owner or due day", () => {
    const before = functionsOf(CONDITION_LIBRARY).claim_condition_guard ?? "";
    const body = (text: string) => text.slice(text.indexOf("RETURNS trigger"));
    const added = [
      "  IF NEW.evidence_count IS DISTINCT FROM OLD.evidence_count AND (NEW.owner_id, NEW.due_on) IS DISTINCT FROM (OLD.owner_id, OLD.due_on) THEN\n    RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_conditions_one_change', MESSAGE = 'claim_conditions: a change of the evidence changes nothing else';\n  END IF;\n",
      "  IF NEW.evidence_count IS DISTINCT FROM OLD.evidence_count AND abs(NEW.evidence_count - OLD.evidence_count) <> 1 THEN\n    RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_conditions_evidence_step', MESSAGE = 'claim_conditions: the evidence moves by one link at a time';\n  END IF;\n",
    ].join("");
    const expected = body(before)
      .replace("  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS (", `${added}  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS (`)
      .replace(
        "IF (NEW.status, NEW.status_note, NEW.owner_id, NEW.due_on) IS DISTINCT FROM (OLD.status, OLD.status_note, OLD.owner_id, OLD.due_on) THEN",
        "IF (NEW.status, NEW.status_note, NEW.owner_id, NEW.due_on, NEW.evidence_count)\n    IS DISTINCT FROM (OLD.status, OLD.status_note, OLD.owner_id, OLD.due_on, OLD.evidence_count) THEN",
      );
    expect(body(conditionGuard)).toBe(expected);
    const list = conditionGuard.slice(conditionGuard.indexOf("FROM (VALUES"), conditionGuard.indexOf(") AS moves"));
    const moves = [...list.matchAll(/\('(\w+)', '(\w+)'\)/g)].map(([, from, to]) => ({ from, to }));
    expect(moves).toEqual(CONDITION_MOVES.map(({ from, to }) => ({ from, to })));
  });

  it("adds the unique keys before the foreign keys that need them, and replaces the plain index of the conditions", () => {
    expect(CONDITION_EVIDENCE).toContain('DROP INDEX "claim_conditions_tenant_id_claim_id_id";');
    for (const key of ["claim_conditions_tenant_id_claim_id_id_unique", "documents_tenant_id_claim_id_id"]) {
      expect(at(CONDITION_EVIDENCE, `ADD CONSTRAINT "${key}" UNIQUE`)).toBeGreaterThan(0);
      for (const foreign of ["condition_documents_condition", "condition_documents_document"]) {
        expect(at(CONDITION_EVIDENCE, `ADD CONSTRAINT "${key}" UNIQUE`)).toBeLessThan(at(CONDITION_EVIDENCE, `ADD CONSTRAINT "${foreign}" FOREIGN KEY`));
      }
    }
  });

  it("writes no rows and never builds a whole row", () => {
    expect(CONDITION_EVIDENCE).not.toMatch(/INSERT INTO "?(audit_log|condition_documents)/);
    expect(CONDITION_EVIDENCE).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
  });
});

describe("the claim notes migration", () => {
  const made = functionsOf(CLAIM_NOTES);
  const audit = made.audit_claim_note_insert ?? "";
  const guard = made.claim_note_no_update ?? "";
  const hand = CLAIM_NOTES.slice(CLAIM_NOTES.indexOf("-- Hand-written from here on"));

  it("makes the guard and the function of the history, and nothing else", () => {
    expect(Object.keys(made).toSorted()).toEqual(["audit_claim_note_insert", "claim_note_no_update"]);
    for (const name of Object.keys(made)) expect(CLAIM_NOTES).toContain(`CREATE FUNCTION public.${name}()`);
  });

  it("runs the history as its owner with a fixed search path, schema names and no caller", () => {
    expect(audit).toContain("SECURITY DEFINER");
    expect(audit).toContain("SET search_path = pg_catalog, pg_temp");
    expect(audit).toContain("PERFORM public.audit_write(");
    expect(CLAIM_NOTES).toMatch(/REVOKE EXECUTE ON FUNCTION public\.audit_claim_note_insert\(\) FROM PUBLIC;/);
  });

  it("runs the guard as the caller, with a fixed search path and no caller", () => {
    expect(guard).toContain("SET search_path = pg_catalog, pg_temp");
    expect(guard).not.toContain("SECURITY DEFINER");
    expect(CLAIM_NOTES).toMatch(/REVOKE EXECUTE ON FUNCTION public\.claim_note_no_update\(\) FROM PUBLIC;/);
  });

  it("refuses every change of a note, whoever makes it, with a constraint of its own", () => {
    const body = guard.slice(guard.indexOf("BEGIN"), guard.indexOf("END;"));
    expect(body.trim()).toBe(
      "BEGIN\n  RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'claim_notes_append_only', MESSAGE = 'claim_notes: notes are never changed';",
    );
    expect(CLAIM_NOTES).toContain('CREATE TRIGGER "claim_notes_no_update" BEFORE UPDATE ON "claim_notes" FOR EACH ROW EXECUTE FUNCTION public.claim_note_no_update();');
  });

  it("writes the keys of the history of a note, the note it corrects and the hash of its text, never the text", () => {
    // The two quoted words of the hash, its encoding and its form, are no keys.
    const keys = callsOf("jsonb_build_object", audit).map((call) => keysOf(call).filter((word) => word !== "UTF8" && word !== "hex"));
    expect(keys).toEqual([[...AUDIT_FIELDS["note.added"]]]);
    expect(audit).toContain("'note.added', 'note', NEW.id::text, NEW.claim_id, NULL,");
    expect(audit).toContain("'correctsId', NEW.corrects_id");
    expect(audit).toContain("'bodySha256', encode(sha256(convert_to(NEW.body, 'UTF8')), 'hex')");
    expect(audit.replace("convert_to(NEW.body", "")).not.toContain("NEW.body");
    expect(CLAIM_NOTES).toContain('CREATE TRIGGER "audit_claim_notes_insert" AFTER INSERT ON "claim_notes" FOR EACH ROW EXECUTE FUNCTION public.audit_claim_note_insert();');
  });

  it("makes the table with its keys and checks, every column but the corrected note not empty", () => {
    for (const column of ['"tenant_id" integer NOT NULL', '"claim_id" integer NOT NULL', '"author_id" integer NOT NULL', '"body" text NOT NULL', '"created_at" timestamp with time zone DEFAULT now() NOT NULL']) {
      expect(CLAIM_NOTES).toContain(column);
    }
    expect(CLAIM_NOTES).toContain('"corrects_id" integer,');
    expect(CLAIM_NOTES).toContain('CONSTRAINT "claim_notes_tenant_id_claim_id_id" UNIQUE("tenant_id","claim_id","id")');
    expect(CLAIM_NOTES).toContain(`CONSTRAINT "claim_notes_body" CHECK (char_length("claim_notes"."body") BETWEEN 1 AND 2000)`);
    expect(CLAIM_NOTES).toContain(`CONSTRAINT "claim_notes_body_text" CHECK ("claim_notes"."body" ~ '[^[:space:]]')`);
    expect(CLAIM_NOTES).toContain(`CONSTRAINT "claim_notes_corrects_earlier" CHECK ("claim_notes"."corrects_id" < "claim_notes"."id")`);
    expect(CLAIM_NOTES).toContain(
      'ADD CONSTRAINT "claim_notes_claim" FOREIGN KEY ("tenant_id","claim_id") REFERENCES "public"."claims"("tenant_id","id") ON DELETE cascade',
    );
    expect(CLAIM_NOTES).toContain('ADD CONSTRAINT "claim_notes_author" FOREIGN KEY ("tenant_id","author_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action');
    expect(CLAIM_NOTES).toContain(
      'ADD CONSTRAINT "claim_notes_corrects" FOREIGN KEY ("tenant_id","claim_id","corrects_id") REFERENCES "public"."claim_notes"("tenant_id","claim_id","id") ON DELETE cascade',
    );
  });

  it("writes no rows, never builds a whole row and guards no delete", () => {
    expect(CLAIM_NOTES).not.toMatch(/INSERT INTO "?(audit_log|claim_notes)/);
    expect(CLAIM_NOTES).not.toMatch(/to_jsonb\(|row_to_json\(|to_json\(/);
    expect(hand).not.toMatch(/BEFORE DELETE|ON DELETE ON/);
  });
});

/** The arguments of a call, split at its own commas only, not at those of the calls inside it. */
function argumentsOf(call: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let at = 0; at < call.length; at += 1) {
    const character = call[at];
    if (character === "'") quoted = !quoted;
    if (quoted) continue;
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) {
      parts.push(call.slice(start, at).trim());
      start = at + 1;
    }
  }
  parts.push(call.slice(start).trim());
  return parts;
}

/** The keys and values of a jsonb_build_object call, at its own level. */
function pairsOf(call: string): [string, string][] {
  const parts = argumentsOf(call);
  const pairs: [string, string][] = [];
  for (let at = 0; at < parts.length; at += 2) pairs.push([(parts[at] ?? "").replace(/^'|'$/g, ""), parts[at + 1] ?? ""]);
  return pairs;
}

describe("the event outbox migration", () => {
  const made = functionsOf(EVENT_OUTBOX);
  const outbox = made.audit_log_outbox ?? "";
  const hand = EVENT_OUTBOX.slice(EVENT_OUTBOX.indexOf("-- Hand-written from here on"));
  const payload = Object.fromEntries(pairsOf(callsOf("jsonb_build_object", outbox)[0] ?? ""));

  it("makes one function, which runs as its owner with a fixed search path, schema names and no caller", () => {
    expect(Object.keys(made)).toEqual(["audit_log_outbox"]);
    expect(outbox).toContain("CREATE FUNCTION public.audit_log_outbox()\nRETURNS trigger");
    expect(outbox).toContain("SECURITY DEFINER");
    expect(outbox).toContain("SET search_path = pg_catalog, pg_temp");
    const tables = [...outbox.matchAll(/(?:FROM|INTO|JOIN)\s+([\w.]+)/g)].map((match) => match[1]);
    expect(tables).toEqual(["public.event_outbox"]);
    expect(EVENT_OUTBOX).toContain("REVOKE EXECUTE ON FUNCTION public.audit_log_outbox() FROM PUBLIC;");
  });

  it("writes one event after each new row of the history, and nothing else", () => {
    expect(EVENT_OUTBOX).toContain('CREATE TRIGGER "audit_log_outbox" AFTER INSERT ON "audit_log" FOR EACH ROW EXECUTE FUNCTION public.audit_log_outbox();');
    expect(hand.match(/CREATE TRIGGER/g)).toHaveLength(1);
    expect(outbox.match(/INSERT INTO/g)).toHaveLength(1);
    expect(outbox).toContain("RETURN NULL;");
  });

  it("makes one uuid and uses it as the event's id in its column and in the message", () => {
    expect(outbox.match(/gen_random_uuid\(\)/g)).toHaveLength(1);
    expect(outbox).toContain("new_event uuid := gen_random_uuid();");
    const values = argumentsOf(callsOf("VALUES ", outbox)[0] ?? "");
    expect(argumentsOf(callsOf("INSERT INTO public.event_outbox ", outbox)[0] ?? "")).toEqual([
      "event_id",
      "audit_id",
      "tenant_id",
      "claim_id",
      "type",
      "version",
      "payload",
      "occurred_at",
    ]);
    expect(values.slice(0, 6)).toEqual(["new_event", "NEW.id", "NEW.tenant_id", "NEW.claim_id", "NEW.action", String(EVENT_VERSION)]);
    expect(values[7]).toBe("NEW.occurred_at");
    expect(payload.id).toBe("new_event");
  });

  it("builds a message with exactly the fields of an event of version 1, inside the entity and the actor too", () => {
    expect(Object.keys(payload).toSorted()).toEqual(Object.keys(eventV1.shape).toSorted());
    expect(Object.keys(Object.fromEntries(pairsOf(callsOf("jsonb_build_object", payload.entity ?? "")[0] ?? "")))).toEqual(Object.keys(eventV1.shape.entity.shape));
    expect(Object.keys(Object.fromEntries(pairsOf(callsOf("jsonb_build_object", payload.actor ?? "")[0] ?? "")))).toEqual(Object.keys(eventV1.shape.actor.shape));
    expect(payload.version).toBe(String(EVENT_VERSION));
    expect(payload.type).toBe("NEW.action");
    expect(payload.tenantId).toBe("NEW.tenant_id");
    expect(payload.claimId).toBe("NEW.claim_id");
    expect(payload.requestId).toBe("NEW.request_id");
    expect(payload.entity).toBe("jsonb_build_object('type', NEW.entity_type, 'id', NEW.entity_id)");
    expect(payload.actor).toBe("jsonb_build_object('type', NEW.actor_type, 'id', NEW.actor_id)");
  });

  it("sends the id of the history as text and the moment in UTC, whatever the session's time zone", () => {
    expect(payload.auditId).toBe("NEW.id::text");
    expect(payload.occurredAt).toBe(`to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
  });

  it("never carries the changed values", () => {
    expect(outbox).not.toMatch(/old_values|new_values|to_jsonb\(|row_to_json\(|to_json\(/);
  });

  it("takes the lock of the history, then writes the starting point and the requirement, then makes the trigger", () => {
    const at = (text: string) => EVENT_OUTBOX.indexOf(text);
    expect(at('LOCK TABLE "audit_log" IN SHARE ROW EXCLUSIVE MODE;')).toBeGreaterThan(at("-- Hand-written from here on"));
    expect(at("LOCK TABLE")).toBeLessThan(at('INSERT INTO "event_outbox_start"'));
    expect(at('INSERT INTO "event_outbox_start"')).toBeLessThan(at("CREATE TRIGGER"));
    expect(at('INSERT INTO "event_consumer_requirement"')).toBeLessThan(at("CREATE TRIGGER"));
    expect(EVENT_OUTBOX).toContain('SELECT 1, clock_timestamp(), coalesce(max("id"), 0) FROM "audit_log";');
    expect(EVENT_OUTBOX).toContain(
      'INSERT INTO "event_consumer_requirement" ("id", "handlers_version", "last_excluded_outbox_id", "set_at") VALUES (1, 1, 0, clock_timestamp());',
    );
    // No events for the rows that are there already.
    expect(EVENT_OUTBOX).not.toMatch(/INSERT INTO "?event_outbox"? /);
  });

  it("makes the tables with their checks, one key on the event's id and none on the row of the history, and no foreign keys", () => {
    expect(EVENT_OUTBOX).toContain('"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "event_outbox_id_seq"');
    expect(EVENT_OUTBOX).toContain('CONSTRAINT "event_outbox_event_id" UNIQUE("event_id")');
    expect(EVENT_OUTBOX).toContain('CREATE INDEX "event_outbox_audit_id" ON "event_outbox" USING btree ("audit_id");');
    expect(EVENT_OUTBOX).not.toMatch(/UNIQUE[^\n]*audit_id|UNIQUE INDEX/);
    expect(EVENT_OUTBOX).toContain('CREATE INDEX "event_outbox_unpublished" ON "event_outbox" USING btree ("id") WHERE "event_outbox"."published_at" IS NULL;');
    for (const check of [
      `CONSTRAINT "event_outbox_type" CHECK ("event_outbox"."type" ~ '^[a-z]+(_[a-z]+)*\\.[a-z]+(_[a-z]+)*$')`,
      'CONSTRAINT "event_outbox_version" CHECK ("event_outbox"."version" >= 1)',
      `CONSTRAINT "event_outbox_payload" CHECK (jsonb_typeof("event_outbox"."payload") = 'object')`,
      'CONSTRAINT "event_outbox_attempts" CHECK ("event_outbox"."attempts" >= 0)',
      'CONSTRAINT "event_outbox_last_error" CHECK (char_length("event_outbox"."last_error") BETWEEN 1 AND 100)',
      'CONSTRAINT "event_outbox_start_one_row" CHECK ("event_outbox_start"."id" = 1)',
      'CONSTRAINT "event_consumer_requirement_one_row" CHECK ("event_consumer_requirement"."id" = 1)',
      'CONSTRAINT "event_consumer_requirement_handlers_version" CHECK ("event_consumer_requirement"."handlers_version" >= 1)',
    ]) {
      expect(EVENT_OUTBOX).toContain(check);
    }
    for (const column of ['"payload" jsonb NOT NULL', '"event_id" uuid NOT NULL', '"audit_id" bigint NOT NULL', '"published_at" timestamp with time zone,', '"last_error" text']) {
      expect(EVENT_OUTBOX).toContain(column);
    }
    expect(EVENT_OUTBOX).not.toMatch(/FOREIGN KEY|REFERENCES/);
  });
});
