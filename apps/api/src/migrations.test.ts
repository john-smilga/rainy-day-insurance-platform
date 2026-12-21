import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import {
  API_SEQUENCES,
  API_WRITES,
  AUDIT_MIGRATION,
  auditMigrationMoment,
  checkAuditSetup,
  checkSameDatabase,
  MigrationRefused,
  newestMigration,
  originalError,
  passwordVerifier,
  prepareApiUser,
  refuseNewerDatabase,
} from "./migrations.js";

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
    'GRANT USAGE ON SEQUENCE "claims_id_seq" TO "made_up"',
    'GRANT USAGE ON SEQUENCE "claim_assignments_id_seq" TO "made_up"',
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
  const older = ALL_COLUMNS.filter(({ table, column }) => table !== "claim_assignments" && !(table === "claims" && later.includes(column)));
  const { done, query } = fakeDatabase(["made_up"], older, ["claims_id_seq"]);
  await prepareApiUser(query, "made_up", async () => "unused");
  const grants = done.filter((sql) => sql.startsWith("GRANT"));
  expect(grants).toContain('GRANT INSERT ("tenant_id", "policy_id", "status", "description", "amount_cents", "reported_on", "channel") ON "claims" TO "made_up"');
  expect(grants).toContain('GRANT UPDATE ("status", "decision_note", "decided_on", "decided_by") ON "claims" TO "made_up"');
  expect(grants.join()).not.toMatch(/claim_assignments|owner_id|filed_by|incident|cause|stage/);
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

test("finds the error of the database inside the one of Drizzle", () => {
  const inner = new Error("made up");
  expect(originalError(new Error("Failed query", { cause: inner }))).toBe(inner);
  expect(originalError(inner)).toBe(inner);
});

/** The answers of a database whose history is set up as it should be. */
const RIGHT = {
  readsLog: true,
  writesLog: false,
  changesLog: false,
  usesLogSequence: false,
  deletes: false,
  tableGrants: [],
  sequenceGrants: ["claims_id_seq USAGE", "claim_assignments_id_seq USAGE"],
  columnGrants: API_WRITES.flatMap(({ privilege, table, columns }) => columns.map((column) => `${table}.${column} ${privilege}`)),
  callsFunction: false,
  functionsSafe: true,
  triggersOn: true,
};

const MOMENT = 1797863836515;
const PRESENT = { ran: true, log: true, start: true, functions: true };

function auditDatabase(answers: Record<string, unknown>, presence: Record<string, boolean> = PRESENT) {
  const asked: { sql: string; values: unknown[] | undefined }[] = [];
  const query = async (sql: string, values?: unknown[]) => {
    asked.push({ sql, values });
    if (sql.includes("AS ran")) return { rows: [{ ...PRESENT, ...presence }] };
    if (sql.includes("information_schema.columns")) return { rows: ALL_COLUMNS };
    if (sql.includes("to_regclass('public.' || name)")) return { rows: API_SEQUENCES.map((name) => ({ name })) };
    return { rows: [answers] };
  };
  return { asked, query };
}

test("the setup of the history passes when it is right", async () => {
  await expect(checkAuditSetup(auditDatabase(RIGHT).query, "made_up", MOMENT)).resolves.toBeUndefined();
});

test("the history is required once the database ran its migration, and not before", async () => {
  const before = auditDatabase(RIGHT, { ran: false, log: false, start: false, functions: false });
  await checkAuditSetup(before.query, "made_up", MOMENT);
  expect(before.asked).toHaveLength(1);
  expect(before.asked[0]?.values).toEqual([MOMENT]);
  expect(before.asked[0]?.sql).toContain("drizzle.__drizzle_migrations WHERE created_at >= $1::bigint");
  // A version whose journal has no such migration asks nothing at all.
  const older = auditDatabase(RIGHT);
  await checkAuditSetup(older.query, "made_up", undefined);
  expect(older.asked).toHaveLength(0);
});

test.each([
  ["no history table", { log: false }, "a table of the history is missing"],
  ["no starting point", { start: false }, "a table of the history is missing"],
  ["a missing function", { functions: false }, "a function of the history is missing"],
])("once its migration ran, the setup of the history fails with %s", async (_name, presence, message) => {
  const { query, asked } = auditDatabase(RIGHT, presence);
  await expect(checkAuditSetup(query, "made_up", MOMENT)).rejects.toThrow(message);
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
  const failure = checkAuditSetup(auditDatabase({ ...RIGHT, ...change }).query, "made_up", MOMENT);
  await expect(failure).rejects.toThrow(MigrationRefused);
  await expect(checkAuditSetup(auditDatabase({ ...RIGHT, ...change }).query, "made_up", MOMENT)).rejects.toThrow(message);
});

test("the rights are asked as the user has them in effect, also through a role it belongs to", async () => {
  const { query, asked } = auditDatabase(RIGHT);
  await checkAuditSetup(query, "made_up", MOMENT);
  const main = asked.at(-1);
  expect(main?.values).toEqual(["made_up"]);
  expect(main?.sql).not.toContain("made_up");
  // Effective rights only: never the grants written on the tables, which miss those of a role or of PUBLIC.
  expect(main?.sql).not.toMatch(/aclexplode|relacl|attacl|information_schema/);
  for (const question of ["has_table_privilege($1, tables.oid, privilege)", "has_column_privilege($1, tables.oid, pg_attribute.attnum, privilege)", "has_sequence_privilege($1, pg_class.oid, privilege)"]) {
    expect(main?.sql).toContain(question);
  }
});

test("the moment of the history's migration comes from the journal", () => {
  expect(auditMigrationMoment({ entries: [{ tag: "0009_claim_owners", when: 5 }, { tag: AUDIT_MIGRATION, when: 9 }] })).toBe(9);
  expect(auditMigrationMoment({ entries: [{ tag: "0009_claim_owners", when: 5 }] })).toBeUndefined();
  expect(() => auditMigrationMoment({ entries: [{ tag: AUDIT_MIGRATION, when: "9" }] })).toThrow(MigrationRefused);
  const files = JSON.parse(readFileSync(new URL("../migrations/meta/_journal.json", import.meta.url), "utf8"));
  expect(auditMigrationMoment(files)).toBe(files.entries.find((entry: { tag: string }) => entry.tag === "0010_audit_log").when);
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
