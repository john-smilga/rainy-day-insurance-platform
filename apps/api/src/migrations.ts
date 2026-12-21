import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { escapeIdentifier, escapeLiteral } from "pg";
import { z } from "zod";
import type { DatabaseConfig } from "./database-config.js";
import type { Query } from "./fill-database.js";

// The retry on a lock, which the seed shares, is still found here by the migration and its tests.
export { LOCK_ERRORS, MIGRATION_ATTEMPTS, originalError, type RetrySettings, retryOnLock, retryWaitMs } from "./lock-retry.js";

/** What PostgreSQL stores instead of a password (SCRAM, RFC 5803), so the password itself is never in SQL or in its log. */
export function passwordVerifier(password: string, salt: Buffer = randomBytes(16), rounds = 4096): string {
  const salted = pbkdf2Sync(password, salt, rounds, 32, "sha256");
  const key = (name: string) => createHmac("sha256", salted).update(name).digest();
  const storedKey = createHash("sha256").update(key("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${rounds}:${salt.toString("base64")}$${storedKey}:${key("Server Key").toString("base64")}`;
}

/** A refusal whose text is safe to log: it names a rule, never a value. */
export class MigrationRefused extends Error {}

type Write = { privilege: "INSERT" | "UPDATE"; table: string; columns: readonly string[] };

/**
 * What the API's user may write, column by column: exactly what the statements of the API name, and what the triggers
 * of the history record. Ids come from their identity columns, and times from their defaults. The version of the
 * incident facts and the deadlines are set by triggers, and the policies and organisations by the seed and the
 * migrations, so none of them is here. A claim starts at the stage of the column's default; a trigger allows only the
 * listed moves of the stage. The status and version of a new condition are the database's: it starts open at version 1,
 * at the moment of the database, and only its status, note, owner and due day change. A new library entry is active at
 * version 1 with the moment of the database; what it holds and whether it is active change. A link of a document to a
 * condition gets its moments from the database, and is only ever marked removed; the number of a condition's links is
 * moved by a trigger that runs as its owner. A note is only ever added, at the moment of the database; nobody changes it.
 */
export const API_WRITES: readonly Write[] = [
  {
    privilege: "INSERT",
    table: "claims",
    columns: ["tenant_id", "policy_id", "status", "description", "amount_cents", "reported_on", "channel", "filed_by", "incident_on", "incident_place", "cause"],
  },
  {
    privilege: "UPDATE",
    table: "claims",
    columns: ["status", "decision_note", "decided_on", "decided_by", "owner_id", "incident_on", "incident_place", "cause", "stage"],
  },
  { privilege: "INSERT", table: "documents", columns: ["id", "tenant_id", "claim_id", "file_name", "content_type", "size_bytes", "uploaded_by"] },
  { privilege: "INSERT", table: "claim_assignments", columns: ["tenant_id", "claim_id", "previous_owner_id", "owner_id", "assigned_by"] },
  {
    privilege: "INSERT",
    table: "claim_conditions",
    columns: ["tenant_id", "claim_id", "title", "reason", "blocking", "owner_id", "due_on", "created_by", "template_id"],
  },
  { privilege: "UPDATE", table: "claim_conditions", columns: ["status", "status_note", "owner_id", "due_on"] },
  { privilege: "INSERT", table: "condition_templates", columns: ["tenant_id", "title", "reason", "blocking", "due_in_days"] },
  { privilege: "UPDATE", table: "condition_templates", columns: ["title", "reason", "blocking", "due_in_days", "active"] },
  { privilege: "INSERT", table: "condition_documents", columns: ["tenant_id", "claim_id", "condition_id", "document_id", "linked_by"] },
  { privilege: "UPDATE", table: "condition_documents", columns: ["unlinked_by"] },
  { privilege: "INSERT", table: "claim_notes", columns: ["tenant_id", "claim_id", "author_id", "body", "corrects_id"] },
];

/** The sequences of the identity columns the API's user fills: enough to number a new row, not to move the numbers. */
export const API_SEQUENCES = [
  "claims_id_seq",
  "claim_assignments_id_seq",
  "claim_conditions_id_seq",
  "condition_templates_id_seq",
  "condition_documents_id_seq",
  "claim_notes_id_seq",
] as const;

const AUDIT_FUNCTIONS = [
  "public.audit_write(integer, text, text, text, integer, jsonb, jsonb)",
  "public.audit_claim_insert()",
  "public.audit_claim_update()",
  "public.audit_document_insert()",
] as const;

const AUDIT_TRIGGERS = [
  ["claims", "audit_claims_insert"],
  ["claims", "audit_claims_update"],
  ["documents", "audit_documents_insert"],
] as const;

/**
 * The functions and triggers of the conditions' history and of the approval guard, held to the same rules as those of
 * the history, once the table of the conditions is there.
 */
const CONDITION_FUNCTIONS = ["public.audit_condition_insert()", "public.audit_condition_update()", "public.claim_approval_guard()"] as const;

const CONDITION_TRIGGERS = [
  ["claim_conditions", "audit_claim_conditions_insert"],
  ["claim_conditions", "audit_claim_conditions_update"],
  ["claims", "claims_approval_guard"],
] as const;

/**
 * The guard of the conditions runs as the caller, so it is only checked to be on: without it the version, the lock of
 * the claim that orders an approval and a condition written at once, and the rules of the moves would be gone.
 */
const CONDITION_GUARD = [["claim_conditions", "claim_conditions_guard"]] as const;

/** The functions and triggers of the library's history, held to the same rules, once the table of the library is there. */
const LIBRARY_FUNCTIONS = ["public.audit_condition_template_insert()", "public.audit_condition_template_update()"] as const;

const LIBRARY_TRIGGERS = [
  ["condition_templates", "audit_condition_templates_insert"],
  ["condition_templates", "audit_condition_templates_update"],
] as const;

/** The version of a library entry is moved by a trigger that runs as the caller, so it is only checked to be on. */
const LIBRARY_GUARD = [["condition_templates", "condition_templates_version"]] as const;

/**
 * The functions and triggers of the links' history and of the evidence step, held to the same rules, once the table of
 * the links is there.
 */
const EVIDENCE_FUNCTIONS = ["public.audit_condition_document_insert()", "public.audit_condition_document_update()", "public.condition_document_evidence()"] as const;

const EVIDENCE_TRIGGERS = [
  ["condition_documents", "audit_condition_documents_insert"],
  ["condition_documents", "audit_condition_documents_update"],
  ["condition_documents", "condition_documents_step_insert"],
  ["condition_documents", "condition_documents_step_update"],
] as const;

/** The guard of the links runs as the caller, so it is only checked to be on: without it, the locks and rules are gone. */
const EVIDENCE_GUARD = [["condition_documents", "condition_documents_guard"]] as const;

/** The function and trigger of the notes' history, held to the same rules, once the migration of the notes has run. */
const NOTE_FUNCTIONS = ["public.audit_claim_note_insert()"] as const;

const NOTE_TRIGGERS = [["claim_notes", "audit_claim_notes_insert"]] as const;

/** The guard that refuses every change of a note runs as the caller, so it is only checked to be on. */
const NOTE_GUARD = [["claim_notes", "claim_notes_no_update"]] as const;

/** The guard's own function, which must be there with the table. */
const NOTE_GUARD_FUNCTIONS = ["public.claim_note_no_update()"] as const;

/** The function and trigger that turn each row of the history into an event, held to the same rules once the outbox is there. */
const OUTBOX_FUNCTIONS = ["public.audit_log_outbox()"] as const;

const OUTBOX_TRIGGERS = [["audit_log", "audit_log_outbox"]] as const;

const SEARCH_PATH = "search_path=pg_catalog, pg_temp";

/** Whether the API's user may call any of these functions. */
const callsAny = (functions: readonly string[]) => functions.map((signature) => `has_function_privilege($1, '${signature}', 'EXECUTE')`).join(" OR ");

/** Whether every one of these functions runs as its owner, the main user, with the fixed search path. */
const allSafe = (functions: readonly string[]) => `(
      SELECT count(*) FROM pg_proc
      WHERE oid IN (${functions.map((signature) => `'${signature}'::regprocedure`).join(", ")})
        AND prosecdef AND proowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) AND proconfig @> ARRAY['${SEARCH_PATH}']
    ) = ${functions.length}`;

/** Whether every one of these triggers is there and on. */
const allOn = (triggers: readonly (readonly [string, string])[]) => `(
      SELECT count(*) FROM pg_trigger JOIN pg_class ON pg_class.oid = pg_trigger.tgrelid JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
      WHERE pg_namespace.nspname = 'public' AND pg_trigger.tgenabled = 'O'
        AND (pg_class.relname, pg_trigger.tgname) IN (${triggers.map(([table, trigger]) => `('${table}', '${trigger}')`).join(", ")})
    ) = ${triggers.length}`;

/** Whether every one of these functions is there. */
const allThere = (functions: readonly string[]) => functions.map((signature) => `to_regprocedure('${signature}') IS NOT NULL`).join(" AND ");

const columnRow = z.object({ table: z.string(), column: z.string() });
const sequenceRow = z.object({ name: z.string() });

/** The writes and sequences of the lists that exist in this database. An older database lacks some of them. */
async function existingGrants(query: Query): Promise<{ writes: Write[]; sequences: string[] }> {
  const tables = [...new Set(API_WRITES.map((write) => write.table))];
  const { rows } = await query(
    `SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [tables],
  );
  const present = new Set(rows.map((row) => columnRow.parse(row)).map(({ table, column }) => `${table}.${column}`));
  const writes = API_WRITES.map((write) => ({ ...write, columns: write.columns.filter((column) => present.has(`${write.table}.${column}`)) })).filter(
    (write) => write.columns.length > 0,
  );
  const { rows: found } = await query("SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass('public.' || name) IS NOT NULL", [[...API_SEQUENCES]]);
  return { writes, sequences: found.map((row) => sequenceRow.parse(row).name) };
}

/**
 * Makes the user of the API when it is missing, and sets what it may do, all in one transaction, so it never holds more
 * for a moment: it reads every table, files and changes claims, adds documents and owner changes, may only read the
 * history, and never deletes. Everything else is taken away first, also a stray grant on a single column. Only tables,
 * columns and sequences that exist are named, so this works on a database migrated up to an older migration too.
 * It cannot change tables or read which migrations ran.
 */
export async function prepareApiUser(query: Query, user: string, readPassword: () => Promise<string>): Promise<void> {
  const name = escapeIdentifier(user);
  await query("BEGIN");
  try {
    const { rows } = await query("SELECT 1 FROM pg_roles WHERE rolname = $1", [user]);
    // PostgreSQL takes no parameters here.
    if (rows.length === 0) await query(`CREATE ROLE ${name} LOGIN PASSWORD ${escapeLiteral(passwordVerifier(await readPassword()))}`);
    // Taking a privilege from a table takes it from each of its columns too.
    await query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${name}`);
    await query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${name}`);
    await query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${name}`);
    const { writes, sequences } = await existingGrants(query);
    for (const { privilege, table, columns } of writes) {
      await query(`GRANT ${privilege} (${columns.map((column) => escapeIdentifier(column)).join(", ")}) ON ${escapeIdentifier(table)} TO ${name}`);
    }
    for (const sequence of sequences) await query(`GRANT USAGE ON SEQUENCE ${escapeIdentifier(sequence)} TO ${name}`);
    await query("COMMIT");
  } catch (error) {
    await query("ROLLBACK");
    throw error;
  }
}

const auditAnswers = z.object({
  readsLog: z.boolean(),
  writesLog: z.boolean(),
  changesLog: z.boolean(),
  usesLogSequence: z.boolean(),
  deletes: z.boolean(),
  tableGrants: z.array(z.string()),
  sequenceGrants: z.array(z.string()),
  columnGrants: z.array(z.string()),
  callsFunction: z.boolean(),
  functionsSafe: z.boolean(),
  triggersOn: z.boolean(),
});

/** Every table of the application, with its oid and name. */
const TABLES = `
  SELECT pg_class.oid, pg_class.relname FROM pg_class JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
  WHERE pg_namespace.nspname = 'public' AND pg_class.relkind IN ('r', 'p')
`;

// Every question goes through has_*_privilege for the API's user, so a right that comes from a role it belongs to, or
// from PUBLIC, counts as its own.
const AUDIT_SETUP = `
  SELECT
    has_table_privilege($1, 'public.audit_log', 'SELECT') AND has_table_privilege($1, 'public.audit_log_start', 'SELECT') AS "readsLog",
    has_any_column_privilege($1, 'public.audit_log', 'INSERT') OR has_any_column_privilege($1, 'public.audit_log', 'UPDATE')
      OR has_any_column_privilege($1, 'public.audit_log', 'REFERENCES') OR has_any_column_privilege($1, 'public.audit_log_start', 'INSERT')
      OR has_any_column_privilege($1, 'public.audit_log_start', 'UPDATE') OR has_any_column_privilege($1, 'public.audit_log_start', 'REFERENCES') AS "writesLog",
    has_table_privilege($1, 'public.audit_log', 'DELETE') OR has_table_privilege($1, 'public.audit_log', 'TRUNCATE')
      OR has_table_privilege($1, 'public.audit_log', 'TRIGGER') OR has_table_privilege($1, 'public.audit_log_start', 'DELETE')
      OR has_table_privilege($1, 'public.audit_log_start', 'TRUNCATE') OR has_table_privilege($1, 'public.audit_log_start', 'TRIGGER') AS "changesLog",
    has_sequence_privilege($1, 'public.audit_log_id_seq', 'USAGE') OR has_sequence_privilege($1, 'public.audit_log_id_seq', 'UPDATE') AS "usesLogSequence",
    EXISTS (SELECT 1 FROM (${TABLES}) AS tables WHERE has_table_privilege($1, tables.oid, 'DELETE')) AS "deletes",
    ARRAY(
      SELECT tables.relname || ' ' || privilege
      FROM (${TABLES}) AS tables, unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS privilege
      WHERE has_table_privilege($1, tables.oid, privilege)
      ORDER BY 1
    ) AS "tableGrants",
    ARRAY(
      SELECT pg_class.relname || ' ' || privilege
      FROM pg_class JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace, unnest(ARRAY['USAGE', 'UPDATE']) AS privilege
      WHERE pg_namespace.nspname = 'public' AND pg_class.relkind = 'S' AND has_sequence_privilege($1, pg_class.oid, privilege)
      ORDER BY 1
    ) AS "sequenceGrants",
    ARRAY(
      SELECT tables.relname || '.' || pg_attribute.attname || ' ' || privilege
      FROM (${TABLES}) AS tables
      JOIN pg_attribute ON pg_attribute.attrelid = tables.oid AND pg_attribute.attnum > 0 AND NOT pg_attribute.attisdropped,
        unnest(ARRAY['INSERT', 'UPDATE', 'REFERENCES']) AS privilege
      WHERE has_column_privilege($1, tables.oid, pg_attribute.attnum, privilege)
      ORDER BY 1
    ) AS "columnGrants",
    ${callsAny(AUDIT_FUNCTIONS)} AS "callsFunction",
    ${allSafe(AUDIT_FUNCTIONS)} AS "functionsSafe",
    ${allOn(AUDIT_TRIGGERS)} AS "triggersOn"
`;

const conditionPresence = z.object({ conditionTable: z.boolean(), functions: z.boolean(), conditionsRan: z.boolean() });

// Whether the conditions' migration ran comes from its moment in the journal ($1), nothing when the journal lacks it.
const CONDITION_PRESENCE = `
  SELECT
    to_regclass('public.claim_conditions') IS NOT NULL AS "conditionTable",
    ${allThere(CONDITION_FUNCTIONS)} AS functions,
    $1::bigint IS NOT NULL AND EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at >= $1::bigint) AS "conditionsRan"
`;

const conditionAnswers = z.object({ callsFunction: z.boolean(), functionsSafe: z.boolean(), triggersOn: z.boolean(), guardOn: z.boolean() });

const CONDITION_SETUP = `
  SELECT
    ${callsAny(CONDITION_FUNCTIONS)} AS "callsFunction",
    ${allSafe(CONDITION_FUNCTIONS)} AS "functionsSafe",
    ${allOn(CONDITION_TRIGGERS)} AS "triggersOn",
    ${allOn(CONDITION_GUARD)} AS "guardOn"
`;

const libraryPresence = z.object({ libraryTable: z.boolean(), functions: z.boolean() });

const LIBRARY_PRESENCE = `
  SELECT
    to_regclass('public.condition_templates') IS NOT NULL AS "libraryTable",
    ${allThere(LIBRARY_FUNCTIONS)} AS functions
`;

const LIBRARY_SETUP = `
  SELECT
    ${callsAny(LIBRARY_FUNCTIONS)} AS "callsFunction",
    ${allSafe(LIBRARY_FUNCTIONS)} AS "functionsSafe",
    ${allOn(LIBRARY_TRIGGERS)} AS "triggersOn",
    ${allOn(LIBRARY_GUARD)} AS "guardOn"
`;

const evidencePresence = z.object({ evidenceTable: z.boolean(), countColumn: z.boolean(), functions: z.boolean(), evidenceRan: z.boolean() });

// Whether the evidence's migration ran comes from its moment in the journal ($1), nothing when the journal lacks it.
const EVIDENCE_PRESENCE = `
  SELECT
    to_regclass('public.condition_documents') IS NOT NULL AS "evidenceTable",
    EXISTS (
      SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'claim_conditions' AND column_name = 'evidence_count'
    ) AS "countColumn",
    ${allThere(EVIDENCE_FUNCTIONS)} AS functions,
    $1::bigint IS NOT NULL AND EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at >= $1::bigint) AS "evidenceRan"
`;

const EVIDENCE_SETUP = `
  SELECT
    ${callsAny(EVIDENCE_FUNCTIONS)} AS "callsFunction",
    ${allSafe(EVIDENCE_FUNCTIONS)} AS "functionsSafe",
    ${allOn(EVIDENCE_TRIGGERS)} AS "triggersOn",
    ${allOn(EVIDENCE_GUARD)} AS "guardOn"
`;

const notePresence = z.object({ noteTable: z.boolean(), functions: z.boolean(), notesRan: z.boolean() });

// Whether the notes' migration ran comes from its moment in the journal ($1), nothing when the journal lacks it.
const NOTE_PRESENCE = `
  SELECT
    to_regclass('public.claim_notes') IS NOT NULL AS "noteTable",
    ${allThere([...NOTE_FUNCTIONS, ...NOTE_GUARD_FUNCTIONS])} AS functions,
    $1::bigint IS NOT NULL AND EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at >= $1::bigint) AS "notesRan"
`;

const NOTE_SETUP = `
  SELECT
    ${callsAny(NOTE_FUNCTIONS)} AS "callsFunction",
    ${allSafe(NOTE_FUNCTIONS)} AS "functionsSafe",
    ${allOn(NOTE_TRIGGERS)} AS "triggersOn",
    ${allOn(NOTE_GUARD)} AS "guardOn"
`;

const outboxPresence = z.object({ outboxTable: z.boolean(), otherTables: z.boolean(), functions: z.boolean(), outboxRan: z.boolean() });

// Whether the outbox's migration ran comes from its moment in the journal ($1), nothing when the journal lacks it.
const OUTBOX_PRESENCE = `
  SELECT
    to_regclass('public.event_outbox') IS NOT NULL AS "outboxTable",
    to_regclass('public.event_outbox_start') IS NOT NULL AND to_regclass('public.event_consumer_requirement') IS NOT NULL AS "otherTables",
    ${allThere(OUTBOX_FUNCTIONS)} AS functions,
    $1::bigint IS NOT NULL AND EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at >= $1::bigint) AS "outboxRan"
`;

const outboxAnswers = z.object({ callsFunction: z.boolean(), functionsSafe: z.boolean(), triggersOn: z.boolean() });

const OUTBOX_SETUP = `
  SELECT
    ${callsAny(OUTBOX_FUNCTIONS)} AS "callsFunction",
    ${allSafe(OUTBOX_FUNCTIONS)} AS "functionsSafe",
    ${allOn(OUTBOX_TRIGGERS)} AS "triggersOn"
`;

const presence = z.object({ ran: z.boolean(), log: z.boolean(), start: z.boolean(), functions: z.boolean() });

/**
 * Checks, as the main user, that the API's user can only read the history and write exactly the columns of
 * `API_WRITES`, and that the tables, triggers and functions of the history are in place, with those of the conditions.
 * Whether each must be there comes from the migrations the database ran: once the one that makes the history has run
 * (`auditMigration`, its moment in the journal), anything of the history missing is refused, and once the one of the
 * conditions has run (`conditionMigration`), anything of the conditions too. Before that, nothing more is asked of
 * them. Those of the library are asked for once its table is there. Once the migration of the links of documents to
 * conditions has run (`evidenceMigration`), their table and the count of a condition's links must be there; before
 * that, they are asked for once their table is. The notes follow the same rule with their own migration
 * (`noteMigration`), and so do the outbox of the events, its starting point and the requirement of its consumers
 * (`outboxMigration`), whose trigger and function are held to the rules of the history. The API's user may only read
 * the outbox: the exact list of its column grants already leaves it no write. Throws naming the first rule that fails,
 * never a value.
 */
export async function checkAuditSetup(
  query: Query,
  user: string,
  auditMigration: number | undefined,
  conditionMigration: number | undefined,
  evidenceMigration: number | undefined,
  noteMigration: number | undefined,
  outboxMigration: number | undefined,
): Promise<void> {
  if (auditMigration === undefined) return;
  const { rows } = await query(
    `SELECT
      to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
        AND EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at >= $1::bigint) AS ran,
      to_regclass('public.audit_log') IS NOT NULL AS log,
      to_regclass('public.audit_log_start') IS NOT NULL AS start,
      ${allThere(AUDIT_FUNCTIONS)} AS functions`,
    [auditMigration],
  );
  const found = presence.parse(rows[0]);
  if (!found.ran) return;
  const fail = (rule: string) => {
    throw new MigrationRefused(`The setup of the history is wrong: ${rule}.`);
  };
  if (!found.log || !found.start) fail("a table of the history is missing");
  if (!found.functions) fail("a function of the history is missing");
  const { writes, sequences } = await existingGrants(query);
  const answers = auditAnswers.parse((await query(AUDIT_SETUP, [user])).rows[0]);
  if (!answers.readsLog) fail("the API's user cannot read the history");
  if (answers.writesLog) fail("the API's user can write the history");
  if (answers.changesLog) fail("the API's user can remove or change rows of the history");
  if (answers.usesLogSequence) fail("the API's user can use the numbers of the history");
  if (answers.deletes) fail("the API's user can delete rows");
  if (answers.tableGrants.length > 0) fail("the API's user has other rights on tables than reading");
  if (!sameList(answers.sequenceGrants, sequences.map((sequence) => `${sequence} USAGE`))) fail("the API's user has other rights on sequences than it needs");
  const expectedColumns = writes.flatMap(({ privilege, table, columns }) => columns.map((column) => `${table}.${column} ${privilege}`));
  if (!sameList(answers.columnGrants, expectedColumns)) fail("the API's user can write other columns than those it needs");
  if (answers.callsFunction) fail("the API's user can call a function of the history");
  if (!answers.functionsSafe) fail("a function of the history is not owned by the main user with a fixed search path");
  if (!answers.triggersOn) fail("a trigger of the history is missing or off");
  // The events follow the history alone. A database migrated up to a migration before the outbox has none of it yet; one
  // that ran it has it all.
  const outbox = outboxPresence.parse((await query(OUTBOX_PRESENCE, [outboxMigration ?? null])).rows[0]);
  if (outbox.outboxRan && (!outbox.outboxTable || !outbox.otherTables)) fail("a table of the events is missing");
  if (outbox.outboxTable) {
    if (!outbox.functions) fail("the function of the events is missing");
    const evented = outboxAnswers.parse((await query(OUTBOX_SETUP, [user])).rows[0]);
    if (evented.callsFunction) fail("the API's user can call the function of the events");
    if (!evented.functionsSafe) fail("the function of the events is not owned by the main user with a fixed search path");
    if (!evented.triggersOn) fail("the trigger of the events is missing or off");
  }
  // A database migrated up to a migration before the conditions has none of these yet, nor anything that came after them.
  const conditions = conditionPresence.parse((await query(CONDITION_PRESENCE, [conditionMigration ?? null])).rows[0]);
  if (!conditions.conditionTable) {
    if (conditions.conditionsRan) fail("the table of the conditions is missing");
    return;
  }
  if (!conditions.functions) fail("a function of the conditions is missing");
  const guarded = conditionAnswers.parse((await query(CONDITION_SETUP, [user])).rows[0]);
  if (guarded.callsFunction) fail("the API's user can call a function of the conditions");
  if (!guarded.functionsSafe) fail("a function of the conditions is not owned by the main user with a fixed search path");
  if (!guarded.triggersOn) fail("a trigger of the conditions is missing or off");
  if (!guarded.guardOn) fail("the guard of the conditions is missing or off");
  // A database migrated up to a migration before the library has none of these yet.
  const library = libraryPresence.parse((await query(LIBRARY_PRESENCE)).rows[0]);
  if (library.libraryTable) {
    if (!library.functions) fail("a function of the library is missing");
    const kept = conditionAnswers.parse((await query(LIBRARY_SETUP, [user])).rows[0]);
    if (kept.callsFunction) fail("the API's user can call a function of the library");
    if (!kept.functionsSafe) fail("a function of the library is not owned by the main user with a fixed search path");
    if (!kept.triggersOn) fail("a trigger of the library is missing or off");
    if (!kept.guardOn) fail("the version of the library is missing or off");
  }
  // A database migrated up to a migration before the links has none of these yet; one that ran it has both.
  const evidence = evidencePresence.parse((await query(EVIDENCE_PRESENCE, [evidenceMigration ?? null])).rows[0]);
  if (evidence.evidenceRan && !evidence.evidenceTable) fail("the table of the evidence is missing");
  if (evidence.evidenceRan && !evidence.countColumn) fail("the count of the evidence is missing");
  if (evidence.evidenceTable) {
    if (!evidence.functions) fail("a function of the evidence is missing");
    const linked = conditionAnswers.parse((await query(EVIDENCE_SETUP, [user])).rows[0]);
    if (linked.callsFunction) fail("the API's user can call a function of the evidence");
    if (!linked.functionsSafe) fail("a function of the evidence is not owned by the main user with a fixed search path");
    if (!linked.triggersOn) fail("a trigger of the evidence is missing or off");
    if (!linked.guardOn) fail("the guard of the evidence is missing or off");
  }
  // A database migrated up to a migration before the notes has none of these yet; one that ran it has them all.
  const notes = notePresence.parse((await query(NOTE_PRESENCE, [noteMigration ?? null])).rows[0]);
  if (notes.notesRan && !notes.noteTable) fail("the table of the notes is missing");
  if (!notes.noteTable) return;
  if (!notes.functions) fail("a function of the notes is missing");
  const kept = conditionAnswers.parse((await query(NOTE_SETUP, [user])).rows[0]);
  if (kept.callsFunction) fail("the API's user can call a function of the notes");
  if (!kept.functionsSafe) fail("a function of the notes is not owned by the main user with a fixed search path");
  if (!kept.triggersOn) fail("a trigger of the notes is missing or off");
  if (!kept.guardOn) fail("the guard of the notes is missing or off");
}

const auditEntry = z.object({ tag: z.string(), when: z.int().min(0) });

/** The moment of the migration with this tag, from Drizzle's journal, or nothing when the journal lacks it. */
function migrationMoment(contents: unknown, tag: string): number | undefined {
  const parsed = z.object({ entries: z.array(auditEntry) }).safeParse(contents);
  if (!parsed.success) throw new MigrationRefused("The journal of the migrations is not valid.");
  return parsed.data.entries.find((entry) => entry.tag === tag)?.when;
}

/** The migration that makes the history. */
export const AUDIT_MIGRATION = "0010_audit_log";

/** The migration that makes the conditions. */
export const CONDITION_MIGRATION = "0013_claim_conditions";

/** The migration that links documents to conditions. */
export const EVIDENCE_MIGRATION = "0015_condition_evidence";

/** The migration that makes the notes. */
export const NOTE_MIGRATION = "0017_claim_notes";

/** The migration that makes the outbox of the events. */
export const OUTBOX_MIGRATION = "0018_event_outbox";

/** The moment of the migration that makes the history, from Drizzle's journal, or nothing when the journal lacks it. */
export const auditMigrationMoment = (contents: unknown) => migrationMoment(contents, AUDIT_MIGRATION);

/** The moment of the migration that makes the conditions, from Drizzle's journal, or nothing when the journal lacks it. */
export const conditionMigrationMoment = (contents: unknown) => migrationMoment(contents, CONDITION_MIGRATION);

/** The moment of the migration that links documents to conditions, from Drizzle's journal, or nothing when it lacks it. */
export const evidenceMigrationMoment = (contents: unknown) => migrationMoment(contents, EVIDENCE_MIGRATION);

/** The moment of the migration that makes the notes, from Drizzle's journal, or nothing when the journal lacks it. */
export const noteMigrationMoment = (contents: unknown) => migrationMoment(contents, NOTE_MIGRATION);

/** The moment of the migration that makes the outbox, from Drizzle's journal, or nothing when the journal lacks it. */
export const outboxMigrationMoment = (contents: unknown) => migrationMoment(contents, OUTBOX_MIGRATION);

const sameList = (first: readonly string[], second: readonly string[]) => JSON.stringify(first.toSorted()) === JSON.stringify(second.toSorted());

const journal = z.object({ entries: z.array(z.object({ when: z.int().min(0) })).min(1) });

/** The moment of the newest migration file this version carries, from Drizzle's journal. */
export function newestMigration(contents: unknown): number {
  const parsed = journal.safeParse(contents);
  if (!parsed.success) throw new MigrationRefused("The journal of the migrations is not valid.");
  return Math.max(...parsed.data.entries.map((entry) => entry.when));
}

/**
 * Stops before anything is touched when the database ran a migration newer than every file of this version: an older
 * program would otherwise give back rights the newer one took away.
 */
export async function refuseNewerDatabase(query: Query, newestFile: number): Promise<void> {
  const { rows } = await query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present");
  if (!z.object({ present: z.boolean() }).parse(rows[0]).present) return;
  const { rows: recorded } = await query("SELECT max(created_at)::text AS newest FROM drizzle.__drizzle_migrations");
  const newest = z.object({ newest: z.string().regex(/^\d+$/).nullable() }).parse(recorded[0]).newest;
  if (newest !== null && BigInt(newest) > BigInt(newestFile)) throw new MigrationRefused("The database has migrations this version does not know.");
}

/** Stops a mix-up of addresses, such as a local one set for only one of the two users. */
export function checkSameDatabase(main: DatabaseConfig, api: DatabaseConfig): void {
  const place = (config: DatabaseConfig) => [config.kind, config.host, config.kind === "local" ? config.port : 5432, config.database].join(" ");
  if (place(main) !== place(api)) throw new Error("DATABASE_URL and MAIN_DATABASE_URL must lead to the same database.");
  if (main.user === api.user) throw new Error("The API must not use the main user of the database.");
}
