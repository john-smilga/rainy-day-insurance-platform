import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import {
  API_SEQUENCES,
  API_WRITES,
  AUDIT_MIGRATION,
  auditMigrationMoment,
  checkAuditSetup,
  retryOnLock,
  CONDITION_MIGRATION,
  conditionMigrationMoment,
  EVIDENCE_MIGRATION,
  evidenceMigrationMoment,
  checkSameDatabase,
  MigrationRefused,
  newestMigration,
  NOTE_MIGRATION,
  noteMigrationMoment,
  originalError,
  OUTBOX_MIGRATION,
  outboxMigrationMoment,
  passwordVerifier,
  prepareApiUser,
  refuseNewerDatabase,
} from "./migrations.js";
import { originalError as sharedOriginalError, retryOnLock as sharedRetry } from "./lock-retry.js";

const ALL_COLUMNS = API_WRITES.flatMap(({ table, columns }) => columns.map((column) => ({ table, column })));

/** A database that knows these users, columns and sequences, and notes every statement. */
function fakeDatabase(users: string[], columns = ALL_COLUMNS, sequences: readonly string[] = API_SEQUENCES, failAt?: string) {
  const done: string[] = [];
  const query = async (sql: string, values?: unknown[]) => {
    done.push(sql);
    if (failAt !== undefined && sql.startsWith(failAt)) throw new Error("made up");
    if (sql.includes("information_schema.columns")) return { rows: columns };
    if (sql.includes("to_regclass('public.' || name)")) return { rows: sequences.map((name) => ({ name })) };
    return { rows: users.includes(String(values?.[0])) ? [{}] : [] };
  };
  return { done, query };
}

test("makes the user of the API once, and never writes its password into SQL", async () => {
  const { done, query } = fakeDatabase([]);
  await prepareApiUser(query, "made_up", async () => "secret-words");
  expect(done[0]).toBe("BEGIN");
  expect(done[2]).toMatch(/^CREATE ROLE "made_up" LOGIN PASSWORD 'SCRAM-SHA-256\$4096:[\w+/=]+\$[\w+/=]+:[\w+/=]+'$/);
  expect(done.join()).not.toContain("secret-words");
  expect(done.at(-1)).toBe("COMMIT");
});

test("takes everything away first, then grants reading, and writing only of the named columns, in one transaction", async () => {
  const { done, query } = fakeDatabase(["made_up"]);
  await prepareApiUser(query, "made_up", () => Promise.reject(new Error("not needed")));
  const changes = done.filter((sql) => /^(BEGIN|COMMIT|REVOKE|GRANT)/.test(sql));
  expect(changes).toEqual([
    "BEGIN",
    'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "made_up"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "made_up"',
    'GRANT SELECT ON ALL TABLES IN SCHEMA public TO "made_up"',
    'GRANT INSERT ("tenant_id", "policy_id", "status", "description", "amount_cents", "reported_on", "channel", "filed_by", "incident_on", "incident_place", "cause") ON "claims" TO "made_up"',
    'GRANT UPDATE ("status", "decision_note", "decided_on", "decided_by", "owner_id", "incident_on", "incident_place", "cause", "stage") ON "claims" TO "made_up"',
    'GRANT INSERT ("id", "tenant_id", "claim_id", "file_name", "content_type", "size_bytes", "uploaded_by") ON "documents" TO "made_up"',
    'GRANT INSERT ("tenant_id", "claim_id", "previous_owner_id", "owner_id", "assigned_by") ON "claim_assignments" TO "made_up"',
    'GRANT INSERT ("tenant_id", "claim_id", "title", "reason", "blocking", "owner_id", "due_on", "created_by", "template_id") ON "claim_conditions" TO "made_up"',
    'GRANT UPDATE ("status", "status_note", "owner_id", "due_on") ON "claim_conditions" TO "made_up"',
    'GRANT INSERT ("tenant_id", "title", "reason", "blocking", "due_in_days") ON "condition_templates" TO "made_up"',
    'GRANT UPDATE ("title", "reason", "blocking", "due_in_days", "active") ON "condition_templates" TO "made_up"',
    'GRANT INSERT ("tenant_id", "claim_id", "condition_id", "document_id", "linked_by") ON "condition_documents" TO "made_up"',
    'GRANT UPDATE ("unlinked_by") ON "condition_documents" TO "made_up"',
    'GRANT INSERT ("tenant_id", "claim_id", "author_id", "body", "corrects_id") ON "claim_notes" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "claims_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "claim_assignments_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "claim_conditions_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "condition_templates_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "condition_documents_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "claim_notes_id_seq" TO "made_up"',
    "COMMIT",
  ]);
  // Never a write on the history, a delete, or a move of the numbers.
  expect(done.join("\n")).not.toMatch(/audit_log|DELETE|TRUNCATE|GRANT USAGE, UPDATE|GRANT ALL/);
  // The version, the deadlines, the cover and the organisations' settings are never the API's to write.
  expect(changes.filter((sql) => sql.startsWith("GRANT INSERT") || sql.startsWith("GRANT UPDATE")).join("\n")).not.toMatch(
    /details_version|assign_by|decide_by|"policies"|"tenants"|cover_limit|deductible|within_days/,
  );
});

test("on an older database, grants only the columns and sequences that exist", async () => {
  const later = ["owner_id", "filed_by", "incident_on", "incident_place", "cause", "stage"];
  const older = ALL_COLUMNS.filter(
    ({ table, column }) => !["claim_assignments", "claim_conditions", "condition_templates", "condition_documents"].includes(table) && !(table === "claims" && later.includes(column)),
  );
  const { done, query } = fakeDatabase(["made_up"], older, ["claims_id_seq"]);
  await prepareApiUser(query, "made_up", async () => "unused");
  const grants = done.filter((sql) => sql.startsWith("GRANT"));
  expect(grants).toContain('GRANT INSERT ("tenant_id", "policy_id", "status", "description", "amount_cents", "reported_on", "channel") ON "claims" TO "made_up"');
  expect(grants).toContain('GRANT UPDATE ("status", "decision_note", "decided_on", "decided_by") ON "claims" TO "made_up"');
  expect(grants.join()).not.toMatch(/claim_assignments|claim_conditions|condition_templates|condition_documents|owner_id|filed_by|incident|cause|stage/);
});

test("on a database before the library, grants the conditions without the library entry they started from", async () => {
  const older = ALL_COLUMNS.filter(
    ({ table, column }) => !["condition_templates", "condition_documents"].includes(table) && !(table === "claim_conditions" && column === "template_id"),
  );
  const { done, query } = fakeDatabase(["made_up"], older, API_SEQUENCES.filter((name) => !["condition_templates_id_seq", "condition_documents_id_seq"].includes(name)));
  await prepareApiUser(query, "made_up", async () => "unused");
  const grants = done.filter((sql) => sql.startsWith("GRANT"));
  expect(grants).toContain('GRANT INSERT ("tenant_id", "claim_id", "title", "reason", "blocking", "owner_id", "due_on", "created_by") ON "claim_conditions" TO "made_up"');
  expect(grants.join()).not.toMatch(/condition_templates|template_id/);
});

test("lets the API's user add a condition and change only its status, note, owner and due day, and number new ones", () => {
  const writes = (privilege: "INSERT" | "UPDATE") =>
    API_WRITES.filter((write) => write.table === "claim_conditions" && write.privilege === privilege).flatMap((write) => write.columns);
  expect(writes("INSERT")).toEqual(["tenant_id", "claim_id", "title", "reason", "blocking", "owner_id", "due_on", "created_by", "template_id"]);
  for (const column of ["status", "version", "created_at", "id", "status_note"]) expect(writes("INSERT")).not.toContain(column);
  expect(writes("UPDATE")).toEqual(["status", "status_note", "owner_id", "due_on"]);
  for (const column of ["title", "reason", "blocking", "version", "created_by", "claim_id", "tenant_id", "template_id"]) expect(writes("UPDATE")).not.toContain(column);
  expect(API_SEQUENCES).toContain("claim_conditions_id_seq");
});

test("lets the API's user add a library entry and change what it holds, never its version, moment or organisation", () => {
  const writes = (privilege: "INSERT" | "UPDATE") =>
    API_WRITES.filter((write) => write.table === "condition_templates" && write.privilege === privilege).flatMap((write) => write.columns);
  expect(writes("INSERT")).toEqual(["tenant_id", "title", "reason", "blocking", "due_in_days"]);
  for (const column of ["active", "version", "created_at", "id"]) expect(writes("INSERT")).not.toContain(column);
  expect(writes("UPDATE")).toEqual(["title", "reason", "blocking", "due_in_days", "active"]);
  for (const column of ["version", "created_at", "id", "tenant_id"]) expect(writes("UPDATE")).not.toContain(column);
  expect(API_SEQUENCES).toContain("condition_templates_id_seq");
});

test("on a database before the evidence, grants the library and the conditions without the links", async () => {
  const older = ALL_COLUMNS.filter(({ table }) => table !== "condition_documents");
  const { done, query } = fakeDatabase(["made_up"], older, API_SEQUENCES.filter((name) => name !== "condition_documents_id_seq"));
  await prepareApiUser(query, "made_up", async () => "unused");
  const grants = done.filter((sql) => sql.startsWith("GRANT"));
  expect(grants).toContain('GRANT UPDATE ("title", "reason", "blocking", "due_in_days", "active") ON "condition_templates" TO "made_up"');
  expect(grants.join()).not.toMatch(/condition_documents/);
});

test("lets the API's user link a document and mark a link removed, never its moments, the count or a delete", () => {
  const writes = (privilege: "INSERT" | "UPDATE") =>
    API_WRITES.filter((write) => write.table === "condition_documents" && write.privilege === privilege).flatMap((write) => write.columns);
  expect(writes("INSERT")).toEqual(["tenant_id", "claim_id", "condition_id", "document_id", "linked_by"]);
  expect(writes("UPDATE")).toEqual(["unlinked_by"]);
  for (const column of ["id", "linked_at", "unlinked_at"]) expect([...writes("INSERT"), ...writes("UPDATE")]).not.toContain(column);
  expect(API_WRITES.flatMap((write) => write.columns)).not.toContain("evidence_count");
  expect(API_WRITES.map((write) => write.privilege)).not.toContain("DELETE");
  expect(API_SEQUENCES).toContain("condition_documents_id_seq");
});

test("lets the API's user change the stage of a claim, never set it on a new one", () => {
  const writes = (privilege: "INSERT" | "UPDATE") => API_WRITES.filter((write) => write.table === "claims" && write.privilege === privilege).flatMap((write) => write.columns);
  expect(writes("UPDATE")).toContain("stage");
  expect(writes("INSERT")).not.toContain("stage");
});

test("undoes everything when a statement fails, so the user never keeps half of it", async () => {
  const { done, query } = fakeDatabase(["made_up"], ALL_COLUMNS, API_SEQUENCES, "GRANT UPDATE");
  await expect(prepareApiUser(query, "made_up", async () => "unused")).rejects.toThrow("made up");
  expect(done.at(-1)).toBe("ROLLBACK");
  expect(done).not.toContain("COMMIT");
});

test("the verifier is the one of the example in RFC 7677", () => {
  // The password, salt and number of rounds of that example. Its server signature follows from this server key.
  const verifier = passwordVerifier("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"));
  expect(verifier).toBe("SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=");
});

test("both users must belong to the same database, and must not be the same", () => {
  const other = "postgres://someone:made-up@localhost:5999/other";
  expect(() => checkSameDatabase(readMainDatabaseConfig({}), readDatabaseConfig({}))).not.toThrow();
  expect(() => checkSameDatabase(readMainDatabaseConfig({}), readDatabaseConfig({ DATABASE_URL: other }))).toThrow("the same database");
  const both = { DATABASE_URL: other, MAIN_DATABASE_URL: other };
  expect(() => checkSameDatabase(readMainDatabaseConfig(both), readDatabaseConfig(both))).toThrow("main user");
});

test("the migration still finds the retry on a lock, which the seed shares, here", () => {
  expect(retryOnLock).toBe(sharedRetry);
  expect(originalError).toBe(sharedOriginalError);
});

/** The answers of a database whose history is set up as it should be. */
const RIGHT = {
  readsLog: true,
  writesLog: false,
  changesLog: false,
  usesLogSequence: false,
  deletes: false,
  tableGrants: [],
  sequenceGrants: API_SEQUENCES.map((sequence) => `${sequence} USAGE`),
  columnGrants: API_WRITES.flatMap(({ privilege, table, columns }) => columns.map((column) => `${table}.${column} ${privilege}`)),
  callsFunction: false,
  functionsSafe: true,
  triggersOn: true,
};

const MOMENT = 1797863836515;
const PRESENT = { ran: true, log: true, start: true, functions: true };
const CONDITION_MOMENT = 1798382400000;
const EVIDENCE_MOMENT = 1799000000000;
const NOTE_MOMENT = 1799500000000;
const OUTBOX_MOMENT = 1799800000000;

/** The answers of a database whose conditions are set up as they should be. */
const CONDITIONS_RIGHT = { callsFunction: false, functionsSafe: true, triggersOn: true, guardOn: true };
const CONDITIONS_PRESENT = { conditionTable: true, functions: true, conditionsRan: true };
const LIBRARY_PRESENT = { libraryTable: true, functions: true };

/** The question about the library's setup, told apart from the one about the conditions by its trigger. */
const isLibrarySetup = (sql: string) => sql.includes('AS "guardOn"') && sql.includes("condition_templates_version");

const EVIDENCE_PRESENT = { evidenceTable: true, countColumn: true, functions: true, evidenceRan: true };

/** The question about the evidence's setup, told apart by its guard. */
const isEvidenceSetup = (sql: string) => sql.includes('AS "guardOn"') && sql.includes("condition_documents_guard");

const NOTES_PRESENT = { noteTable: true, functions: true, notesRan: true };

const OUTBOX_RIGHT = { callsFunction: false, functionsSafe: true, triggersOn: true };
const OUTBOX_PRESENT = { outboxTable: true, otherTables: true, functions: true, outboxRan: true };

/** The question about the outbox's setup, told apart by its function. */
const isOutboxSetup = (sql: string) => sql.includes("'public.audit_log_outbox()'::regprocedure");

/** The question about the notes' setup, told apart by their guard. */
const isNoteSetup = (sql: string) => sql.includes('AS "guardOn"') && sql.includes("claim_notes_no_update");

function auditDatabase(
  answers: Record<string, unknown>,
  presence: Record<string, boolean> = PRESENT,
  conditions: Record<string, boolean> = CONDITIONS_RIGHT,
  conditionsPresent: Record<string, boolean> = CONDITIONS_PRESENT,
  library: Record<string, boolean> = CONDITIONS_RIGHT,
  libraryPresent: Record<string, boolean> = LIBRARY_PRESENT,
  evidence: Record<string, boolean> = CONDITIONS_RIGHT,
  evidencePresent: Record<string, boolean> = EVIDENCE_PRESENT,
  notes: Record<string, boolean> = CONDITIONS_RIGHT,
  notesPresent: Record<string, boolean> = NOTES_PRESENT,
  outbox: Record<string, boolean> = OUTBOX_RIGHT,
  outboxPresent: Record<string, boolean> = OUTBOX_PRESENT,
) {
  const asked: { sql: string; values: unknown[] | undefined }[] = [];
  const query = async (sql: string, values?: unknown[]) => {
    asked.push({ sql, values });
    if (sql.includes("AS ran")) return { rows: [{ ...PRESENT, ...presence }] };
    if (sql.includes('AS "outboxTable"')) return { rows: [{ ...OUTBOX_PRESENT, ...outboxPresent }] };
    if (isOutboxSetup(sql)) return { rows: [{ ...OUTBOX_RIGHT, ...outbox }] };
    if (sql.includes('AS "conditionTable"')) return { rows: [{ ...CONDITIONS_PRESENT, ...conditionsPresent }] };
    if (sql.includes('AS "libraryTable"')) return { rows: [{ ...LIBRARY_PRESENT, ...libraryPresent }] };
    if (isLibrarySetup(sql)) return { rows: [{ ...CONDITIONS_RIGHT, ...library }] };
    if (sql.includes('AS "evidenceTable"')) return { rows: [{ ...EVIDENCE_PRESENT, ...evidencePresent }] };
    if (isEvidenceSetup(sql)) return { rows: [{ ...CONDITIONS_RIGHT, ...evidence }] };
    if (sql.includes('AS "noteTable"')) return { rows: [{ ...NOTES_PRESENT, ...notesPresent }] };
    if (isNoteSetup(sql)) return { rows: [{ ...CONDITIONS_RIGHT, ...notes }] };
    if (sql.includes('AS "guardOn"')) return { rows: [{ ...CONDITIONS_RIGHT, ...conditions }] };
    if (sql.includes("information_schema.columns")) return { rows: ALL_COLUMNS };
    if (sql.includes("to_regclass('public.' || name)")) return { rows: API_SEQUENCES.map((name) => ({ name })) };
    return { rows: [answers] };
  };
  return { asked, query };
}

test("the setup of the history passes when it is right", async () => {
  await expect(checkAuditSetup(auditDatabase(RIGHT).query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
});

test("the history is required once the database ran its migration, and not before", async () => {
  const before = auditDatabase(RIGHT, { ran: false, log: false, start: false, functions: false });
  await checkAuditSetup(before.query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  expect(before.asked).toHaveLength(1);
  expect(before.asked[0]?.values).toEqual([MOMENT]);
  expect(before.asked[0]?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
  // A version whose journal has no such migration asks nothing at all.
  const older = auditDatabase(RIGHT);
  await checkAuditSetup(older.query, "made_up", undefined, undefined, undefined, undefined, undefined);
  expect(older.asked).toHaveLength(0);
});

test.each([
  ["no history table", { log: false }, "a table of the history is missing"],
  ["no starting point", { start: false }, "a table of the history is missing"],
  ["a missing function", { functions: false }, "a function of the history is missing"],
])("once its migration ran, the setup of the history fails with %s", async (_name, presence, message) => {
  const { query, asked } = auditDatabase(RIGHT, presence);
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
  expect(asked).toHaveLength(1);
});

test.each([
  ["no reading of the history", { readsLog: false }, "cannot read the history"],
  ["a write on a column of the history", { writesLog: true }, "can write the history"],
  ["a delete, truncate or trigger on the history", { changesLog: true }, "remove or change rows of the history"],
  ["the numbers of the history", { usesLogSequence: true }, "numbers of the history"],
  ["a delete anywhere", { deletes: true }, "can delete rows"],
  ["an insert on a whole table", { tableGrants: ["people INSERT"] }, "other rights on tables"],
  ["a maintenance right on a table", { tableGrants: ["claims MAINTAIN"] }, "other rights on tables"],
  ["a move of the claim numbers", { sequenceGrants: [...RIGHT.sequenceGrants, "claims_id_seq UPDATE"] }, "other rights on sequences"],
  ["a missing sequence", { sequenceGrants: ["claims_id_seq USAGE"] }, "other rights on sequences"],
  ["an update of one more column", { columnGrants: [...RIGHT.columnGrants, "claims.description UPDATE"] }, "other columns"],
  ["one write too few", { columnGrants: RIGHT.columnGrants.slice(1) }, "other columns"],
  ["a call of a function of the history", { callsFunction: true }, "call a function"],
  ["a function that is not safe", { functionsSafe: false }, "fixed search path"],
  ["a trigger that is off", { triggersOn: false }, "trigger of the history"],
])("the setup of the history fails with %s, naming the rule and no value", async (_name, change, message) => {
  const failure = checkAuditSetup(auditDatabase({ ...RIGHT, ...change }).query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  await expect(failure).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(auditDatabase({ ...RIGHT, ...change }).query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test("the rights are asked as the user has them in effect, also through a role it belongs to", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const main = asked.find((question) => question.sql.includes('"columnGrants"'));
  expect(main?.values).toEqual(["made_up"]);
  expect(main?.sql).not.toContain("made_up");
  // Effective rights only: never the grants written on the tables, which miss those of a role or of PUBLIC.
  expect(main?.sql).not.toMatch(/aclexplode|relacl|attacl|information_schema/);
  for (const question of ["has_table_privilege($1, tables.oid, privilege)", "has_column_privilege($1, tables.oid, pg_attribute.attnum, privilege)", "has_sequence_privilege($1, pg_class.oid, privilege)"]) {
    expect(main?.sql).toContain(question);
  }
});

test("the setup of the conditions asks for their functions and triggers, the approval guard and the guard of the conditions", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const presence = asked.find((question) => question.sql.includes('AS "conditionTable"'))?.sql ?? "";
  expect(presence).toContain("to_regclass('public.claim_conditions')");
  for (const name of ["audit_condition_insert", "audit_condition_update", "claim_approval_guard"]) expect(presence).toContain(`to_regprocedure('public.${name}()')`);
  const setup = asked.find((question) => question.sql.includes('AS "guardOn"') && !isLibrarySetup(question.sql) && !isEvidenceSetup(question.sql) && !isNoteSetup(question.sql));
  expect(setup?.values).toEqual(["made_up"]);
  for (const name of ["audit_condition_insert", "audit_condition_update", "claim_approval_guard"]) {
    expect(setup?.sql).toContain(`has_function_privilege($1, 'public.${name}()', 'EXECUTE')`);
    expect(setup?.sql).toContain(`'public.${name}()'::regprocedure`);
  }
  for (const [table, trigger] of [
    ["claim_conditions", "audit_claim_conditions_insert"],
    ["claim_conditions", "audit_claim_conditions_update"],
    ["claims", "claims_approval_guard"],
    ["claim_conditions", "claim_conditions_guard"],
  ]) {
    expect(setup?.sql).toContain(`('${table}', '${trigger}')`);
  }
  // The guard of the conditions runs as the caller, so it is only asked to be on.
  expect(setup?.sql).not.toContain("claim_condition_guard()");
});

test("a database migrated up to before the conditions is not asked about them", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, { conditionTable: false, functions: false, conditionsRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
  expect(asked.some((question) => question.sql.includes('AS "guardOn"'))).toBe(false);
});

test("once the conditions' migration ran, a missing table of the conditions is refused", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, { conditionTable: false, functions: false, conditionsRan: true });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(new MigrationRefused("The setup of the history is wrong: the table of the conditions is missing."));
  const presence = asked.find((question) => question.sql.includes('AS "conditionTable"'));
  expect(presence?.values).toEqual([CONDITION_MOMENT]);
  expect(presence?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
});

test("a version whose journal has no conditions' migration asks whether it ran with nothing", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, { conditionTable: false, functions: false, conditionsRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, undefined, undefined, undefined, undefined)).resolves.toBeUndefined();
  expect(asked.find((question) => question.sql.includes('AS "conditionTable"'))?.values).toEqual([null]);
});

test.each([
  ["a missing function of the conditions", {}, { functions: false }, "a function of the conditions is missing"],
  ["a call of a function of the conditions", { callsFunction: true }, {}, "call a function of the conditions"],
  ["a function of the conditions that is not safe", { functionsSafe: false }, {}, "function of the conditions is not owned"],
  ["a trigger of the conditions that is off", { triggersOn: false }, {}, "a trigger of the conditions is missing or off"],
  ["a guard of the conditions that is off", { guardOn: false }, {}, "the guard of the conditions is missing or off"],
])("the setup of the conditions fails with %s, naming the rule and no value", async (_name, answers, present, message) => {
  const failure = checkAuditSetup(auditDatabase(RIGHT, PRESENT, answers, present).query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  await expect(failure).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(auditDatabase(RIGHT, PRESENT, answers, present).query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test("the setup of the library asks for its history's functions and triggers, and its version trigger to be on", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const presence = asked.find((question) => question.sql.includes('AS "libraryTable"'))?.sql ?? "";
  expect(presence).toContain("to_regclass('public.condition_templates')");
  for (const name of ["audit_condition_template_insert", "audit_condition_template_update"]) expect(presence).toContain(`to_regprocedure('public.${name}()')`);
  const setup = asked.find((question) => isLibrarySetup(question.sql));
  expect(setup?.values).toEqual(["made_up"]);
  for (const name of ["audit_condition_template_insert", "audit_condition_template_update"]) {
    expect(setup?.sql).toContain(`has_function_privilege($1, 'public.${name}()', 'EXECUTE')`);
    expect(setup?.sql).toContain(`'public.${name}()'::regprocedure`);
  }
  for (const trigger of ["audit_condition_templates_insert", "audit_condition_templates_update", "condition_templates_version"]) {
    expect(setup?.sql).toContain(`('condition_templates', '${trigger}')`);
  }
  // The version runs as the caller, so it is only asked to be on.
  expect(setup?.sql).not.toContain("condition_template_version()");
});

test("a database without the library's table is not asked about it", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, { libraryTable: false, functions: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
  expect(asked.some((question) => isLibrarySetup(question.sql))).toBe(false);
});

test.each([
  ["a missing function of the library", {}, { functions: false }, "a function of the library is missing"],
  ["a call of a function of the library", { callsFunction: true }, {}, "call a function of the library"],
  ["a function of the library that is not safe", { functionsSafe: false }, {}, "function of the library is not owned"],
  ["a trigger of the library that is off", { triggersOn: false }, {}, "a trigger of the library is missing or off"],
  ["the version of the library that is off", { guardOn: false }, {}, "the version of the library is missing or off"],
])("the setup of the library fails with %s, naming the rule and no value", async (_name, answers, present, message) => {
  const database = () => auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, answers, present);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test("the setup of the evidence asks for its functions and triggers, and its guard to be on", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const presence = asked.find((question) => question.sql.includes('AS "evidenceTable"'))?.sql ?? "";
  expect(presence).toContain("to_regclass('public.condition_documents')");
  const functions = ["audit_condition_document_insert", "audit_condition_document_update", "condition_document_evidence"];
  for (const name of functions) expect(presence).toContain(`to_regprocedure('public.${name}()')`);
  const setup = asked.find((question) => isEvidenceSetup(question.sql));
  expect(setup?.values).toEqual(["made_up"]);
  for (const name of functions) {
    expect(setup?.sql).toContain(`has_function_privilege($1, 'public.${name}()', 'EXECUTE')`);
    expect(setup?.sql).toContain(`'public.${name}()'::regprocedure`);
  }
  for (const trigger of ["audit_condition_documents_insert", "audit_condition_documents_update", "condition_documents_step_insert", "condition_documents_step_update", "condition_documents_guard"]) {
    expect(setup?.sql).toContain(`('condition_documents', '${trigger}')`);
  }
  // The guard runs as the caller, so it is only asked to be on.
  expect(setup?.sql).not.toContain("condition_document_guard()");
});

test("a database without the evidence's table is not asked about it", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, CONDITIONS_RIGHT, {
    evidenceTable: false,
    countColumn: false,
    functions: false,
    evidenceRan: false,
  });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
  expect(asked.some((question) => isEvidenceSetup(question.sql))).toBe(false);
});

test.each([
  ["a missing function of the evidence", {}, { functions: false }, "a function of the evidence is missing"],
  ["a call of a function of the evidence", { callsFunction: true }, {}, "call a function of the evidence"],
  ["a function of the evidence that is not safe", { functionsSafe: false }, {}, "function of the evidence is not owned"],
  ["a step or a trigger of the history that is off", { triggersOn: false }, {}, "a trigger of the evidence is missing or off"],
  ["the guard of the evidence that is off", { guardOn: false }, {}, "the guard of the evidence is missing or off"],
])("the setup of the evidence fails with %s, naming the rule and no value", async (_name, answers, present, message) => {
  const database = () => auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, answers, present);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test.each([
  ["no table of the links", { evidenceTable: false, functions: false }, "the table of the evidence is missing"],
  ["no count of the links", { countColumn: false }, "the count of the evidence is missing"],
])("once the evidence's migration ran, the setup fails with %s", async (_name, present, message) => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, CONDITIONS_RIGHT, present);
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(new MigrationRefused(`The setup of the history is wrong: ${message}.`));
  const presence = asked.find((question) => question.sql.includes('AS "evidenceTable"'));
  expect(presence?.values).toEqual([EVIDENCE_MOMENT]);
  expect(presence?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
  expect(presence?.sql).toContain("table_name = 'claim_conditions' AND column_name = 'evidence_count'");
});

test("a version whose journal has no evidence's migration asks whether it ran with nothing, and passes without the links", async () => {
  const { query, asked } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, CONDITIONS_RIGHT, {
    evidenceTable: false,
    countColumn: false,
    functions: false,
    evidenceRan: false,
  });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, undefined, undefined, undefined)).resolves.toBeUndefined();
  expect(asked.find((question) => question.sql.includes('AS "evidenceTable"'))?.values).toEqual([null]);
});

test("the evidence is still checked on a database without the library's table", async () => {
  const { query } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, { libraryTable: false, functions: false }, CONDITIONS_RIGHT, { evidenceTable: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow("the table of the evidence is missing");
});

test("the moment of the evidence's migration comes from the journal", () => {
  expect(evidenceMigrationMoment({ entries: [{ tag: CONDITION_MIGRATION, when: 13 }, { tag: EVIDENCE_MIGRATION, when: 15 }] })).toBe(15);
  expect(evidenceMigrationMoment({ entries: [{ tag: CONDITION_MIGRATION, when: 13 }] })).toBeUndefined();
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(evidenceMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0015_condition_evidence").when);
});

const ALL_RIGHT = [PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, CONDITIONS_RIGHT, EVIDENCE_PRESENT] as const;

test("the setup of the notes asks for their history's function and trigger, and their guard to be on", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const presence = asked.find((question) => question.sql.includes('AS "noteTable"'));
  expect(presence?.values).toEqual([NOTE_MOMENT]);
  expect(presence?.sql).toContain("to_regclass('public.claim_notes')");
  expect(presence?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
  for (const name of ["audit_claim_note_insert", "claim_note_no_update"]) expect(presence?.sql).toContain(`to_regprocedure('public.${name}()')`);
  const setup = asked.find((question) => isNoteSetup(question.sql));
  expect(setup?.values).toEqual(["made_up"]);
  expect(setup?.sql).toContain("has_function_privilege($1, 'public.audit_claim_note_insert()', 'EXECUTE')");
  expect(setup?.sql).toContain("'public.audit_claim_note_insert()'::regprocedure");
  for (const trigger of ["audit_claim_notes_insert", "claim_notes_no_update"]) expect(setup?.sql).toContain(`('claim_notes', '${trigger}')`);
  // The guard runs as the caller, so it is only asked to be on.
  expect(setup?.sql).not.toContain("'public.claim_note_no_update()'::regprocedure");
  expect(setup?.sql).not.toContain("has_function_privilege($1, 'public.claim_note_no_update()'");
});

test("a database migrated up to before the notes is not asked about them, and passes", async () => {
  const { query, asked } = auditDatabase(RIGHT, ...ALL_RIGHT, CONDITIONS_RIGHT, { noteTable: false, functions: false, notesRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
  expect(asked.some((question) => isNoteSetup(question.sql))).toBe(false);
});

test("a version whose journal has no notes' migration asks whether it ran with nothing, and passes without the table", async () => {
  const { query, asked } = auditDatabase(RIGHT, ...ALL_RIGHT, CONDITIONS_RIGHT, { noteTable: false, functions: false, notesRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, undefined, undefined)).resolves.toBeUndefined();
  expect(asked.find((question) => question.sql.includes('AS "noteTable"'))?.values).toEqual([null]);
});

test("once the notes' migration ran, a missing table of the notes is refused", async () => {
  const { query } = auditDatabase(RIGHT, ...ALL_RIGHT, CONDITIONS_RIGHT, { noteTable: false, functions: false, notesRan: true });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(
    new MigrationRefused("The setup of the history is wrong: the table of the notes is missing."),
  );
});

test.each([
  ["a missing function of the notes", {}, { functions: false }, "a function of the notes is missing"],
  ["a call of a function of the notes", { callsFunction: true }, {}, "call a function of the notes"],
  ["a function of the notes that is not safe", { functionsSafe: false }, {}, "function of the notes is not owned"],
  ["a trigger of the notes' history that is off", { triggersOn: false }, {}, "a trigger of the notes is missing or off"],
  ["the guard that refuses a change of a note that is off", { guardOn: false }, {}, "the guard of the notes is missing or off"],
])("the setup of the notes fails with %s, naming the rule and no value", async (_name, answers, present, message) => {
  const database = () => auditDatabase(RIGHT, ...ALL_RIGHT, answers, present);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test("the notes are still checked on a database without the evidence's table", async () => {
  const noEvidence = { evidenceTable: false, countColumn: false, functions: false, evidenceRan: false };
  const { query } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, CONDITIONS_PRESENT, CONDITIONS_RIGHT, LIBRARY_PRESENT, CONDITIONS_RIGHT, noEvidence, { guardOn: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow("the guard of the notes is missing or off");
});

test("the moment of the notes' migration comes from the journal, and the migration passes it on", () => {
  expect(noteMigrationMoment({ entries: [{ tag: EVIDENCE_MIGRATION, when: 15 }, { tag: NOTE_MIGRATION, when: 17 }] })).toBe(17);
  expect(noteMigrationMoment({ entries: [{ tag: EVIDENCE_MIGRATION, when: 15 }] })).toBeUndefined();
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(noteMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0017_claim_notes").when);
  const migrate = readFileSync(new URL("./migrate.ts", import.meta.url), "utf8");
  expect(migrate).toContain("const noteMigration = noteMigrationMoment(journal);");
  expect(migrate).toContain("checkAuditSetup(query, api.user, auditMigration, conditionMigration, evidenceMigration, noteMigration, outboxMigration)");
});

test("lets the API's user only add a note, naming its five columns, never its id, moment, a change or a delete", () => {
  const writes = API_WRITES.filter((write) => write.table === "claim_notes");
  expect(writes).toEqual([{ privilege: "INSERT", table: "claim_notes", columns: ["tenant_id", "claim_id", "author_id", "body", "corrects_id"] }]);
  expect(API_SEQUENCES).toContain("claim_notes_id_seq");
});

test("the moment of the history's migration comes from the journal", () => {
  expect(auditMigrationMoment({ entries: [{ tag: "0009_claim_owners", when: 5 }, { tag: AUDIT_MIGRATION, when: 9 }] })).toBe(9);
  expect(auditMigrationMoment({ entries: [{ tag: "0009_claim_owners", when: 5 }] })).toBeUndefined();
  expect(() => auditMigrationMoment({ entries: [{ tag: AUDIT_MIGRATION, when: "9" }] })).toThrow(MigrationRefused);
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(auditMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0010_audit_log").when);
});

test("the moment of the conditions' migration comes from the journal", () => {
  expect(conditionMigrationMoment({ entries: [{ tag: AUDIT_MIGRATION, when: 9 }, { tag: CONDITION_MIGRATION, when: 13 }] })).toBe(13);
  expect(conditionMigrationMoment({ entries: [{ tag: AUDIT_MIGRATION, when: 9 }] })).toBeUndefined();
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(conditionMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0013_claim_conditions").when);
});

function journalDatabase(recorded: string | null | undefined) {
  return async (sql: string) => {
    if (sql.includes("to_regclass('drizzle.__drizzle_migrations')")) return { rows: [{ present: recorded !== undefined }] };
    return { rows: [{ newest: recorded ?? null }] };
  };
}

test("a database newer than the files of this version is refused, an equal or older one passes", async () => {
  await expect(refuseNewerDatabase(journalDatabase("1797862154326"), 1797862154325)).rejects.toThrow("The database has migrations this version does not know.");
  await expect(refuseNewerDatabase(journalDatabase("1797862154325"), 1797862154325)).resolves.toBeUndefined();
  await expect(refuseNewerDatabase(journalDatabase("1797826876484"), 1797862154325)).resolves.toBeUndefined();
  await expect(refuseNewerDatabase(journalDatabase(null), 1797862154325)).resolves.toBeUndefined();
  await expect(refuseNewerDatabase(journalDatabase(undefined), 1797862154325)).resolves.toBeUndefined();
});

test("the newest migration comes from the journal, which must hold whole numbers", () => {
  expect(newestMigration({ entries: [{ when: 5 }, { when: 9 }, { when: 7 }] })).toBe(9);
  for (const journal of [{ entries: [{ when: 1.5 }] }, { entries: [{ when: "9" }] }, { entries: [] }, {}, null]) {
    expect(() => newestMigration(journal)).toThrow(MigrationRefused);
  }
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(newestMigration(files)).toBe(Math.max(...files.entries.map((entry: { when: number }) => entry.when)));
});

test("0016_task_indexes.sql adds the two partial indexes of the task list and nothing else", () => {
  const file = readFileSync(new URL("../migrations/0016_task_indexes.sql", import.meta.url), "utf8");
  const statements = file
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  expect(statements).toEqual([
    `CREATE INDEX "claim_conditions_open_tenant_id_owner_id_due_on" ON "claim_conditions" USING btree ("tenant_id","owner_id","due_on","id") WHERE "claim_conditions"."status" = 'open';`,
    `CREATE INDEX "claims_undecided_tenant_id_owner_id_decide_by" ON "claims" USING btree ("tenant_id","owner_id","decide_by","id") WHERE "claims"."status" IN ('open', 'in review');`,
  ]);
});

/** The answers of a database whose outbox is set up as these say, everything else right. */
const outboxDatabase = (outbox: Record<string, boolean>, present: Record<string, boolean> = OUTBOX_PRESENT) =>
  auditDatabase(RIGHT, ...ALL_RIGHT, CONDITIONS_RIGHT, NOTES_PRESENT, outbox, present);

test("the setup of the outbox asks for its function and trigger, as the API's user has them in effect", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT);
  const presence = asked.find((question) => question.sql.includes('AS "outboxTable"'));
  expect(presence?.values).toEqual([OUTBOX_MOMENT]);
  expect(presence?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
  for (const table of ["event_outbox", "event_outbox_start", "event_consumer_requirement"]) expect(presence?.sql).toContain(`to_regclass('public.${table}')`);
  expect(presence?.sql).toContain("to_regprocedure('public.audit_log_outbox()')");
  const setup = asked.find((question) => isOutboxSetup(question.sql));
  expect(setup?.values).toEqual(["made_up"]);
  expect(setup?.sql).toContain("has_function_privilege($1, 'public.audit_log_outbox()', 'EXECUTE')");
  expect(setup?.sql).toContain("prosecdef AND proowner");
  expect(setup?.sql).toContain("('audit_log', 'audit_log_outbox')");
});

test("a database migrated up to before the outbox is not asked about it, and passes", async () => {
  const { query, asked } = outboxDatabase(OUTBOX_RIGHT, { outboxTable: false, otherTables: false, functions: false, outboxRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).resolves.toBeUndefined();
  expect(asked.some((question) => isOutboxSetup(question.sql))).toBe(false);
});

test("a version whose journal has no outbox's migration asks whether it ran with nothing, and passes without it", async () => {
  const { query, asked } = outboxDatabase(OUTBOX_RIGHT, { outboxTable: false, otherTables: false, functions: false, outboxRan: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, undefined)).resolves.toBeUndefined();
  expect(asked.find((question) => question.sql.includes('AS "outboxTable"'))?.values).toEqual([null]);
});

test.each([
  ["no outbox", { outboxTable: false, functions: false }],
  ["no starting point or requirement", { otherTables: false }],
])("once the outbox's migration ran, the setup fails with %s", async (_name, present) => {
  const { query } = outboxDatabase(OUTBOX_RIGHT, present);
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(
    new MigrationRefused("The setup of the history is wrong: a table of the events is missing."),
  );
});

test.each([
  ["a missing function of the events", {}, { functions: false }, "the function of the events is missing"],
  ["a call of the function of the events", { callsFunction: true }, {}, "can call the function of the events"],
  ["a function of the events that is not safe", { functionsSafe: false }, {}, "the function of the events is not owned"],
  ["the trigger of the events that is off", { triggersOn: false }, {}, "the trigger of the events is missing or off"],
])("the setup of the outbox fails with %s, naming the rule and no value", async (_name, answers, present, message) => {
  const database = () => outboxDatabase(answers, { ...OUTBOX_PRESENT, ...present });
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(database().query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(message);
});

test("the outbox follows the history alone: it is checked on a database without the conditions too", async () => {
  const noConditions = { conditionTable: false, functions: false, conditionsRan: false };
  const { query } = auditDatabase(RIGHT, PRESENT, CONDITIONS_RIGHT, noConditions, ...ALL_RIGHT.slice(3), CONDITIONS_RIGHT, NOTES_PRESENT, { triggersOn: false });
  await expect(checkAuditSetup(query, "made_up", MOMENT, CONDITION_MOMENT, EVIDENCE_MOMENT, NOTE_MOMENT, OUTBOX_MOMENT)).rejects.toThrow(
    "the trigger of the events is missing or off",
  );
});

test("the API's user may write nothing of the events and number none of them", () => {
  expect(API_WRITES.map((write) => write.table).join()).not.toMatch(/event/);
  expect(API_SEQUENCES.join()).not.toMatch(/event/);
});

test("the moment of the outbox's migration comes from the journal, and the migration passes it on", () => {
  expect(outboxMigrationMoment({ entries: [{ tag: NOTE_MIGRATION, when: 17 }, { tag: OUTBOX_MIGRATION, when: 18 }] })).toBe(18);
  expect(outboxMigrationMoment({ entries: [{ tag: NOTE_MIGRATION, when: 17 }] })).toBeUndefined();
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(outboxMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0018_event_outbox").when);
  const migrate = readFileSync(new URL("./migrate.ts", import.meta.url), "utf8");
  expect(migrate).toContain("const outboxMigration = outboxMigrationMoment(journal);");
});
