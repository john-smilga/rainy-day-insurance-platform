import { expect, test } from "vitest";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import { checkSameDatabase, originalError, passwordVerifier, prepareApiUser } from "./migrations.js";

function fakeDatabase(users: string[]) {
  const done: string[] = [];
  const query = async (sql: string, values?: unknown[]) => {
    done.push(sql);
    return { rows: users.includes(String(values?.[0])) ? [{}] : [] };
  };
  return { done, query };
}

test("makes the user of the API once, and never writes its password into SQL", async () => {
  const { done, query } = fakeDatabase([]);
  await prepareApiUser(query, "made_up", async () => "secret-words");
  expect(done[1]).toMatch(/^CREATE ROLE "made_up" LOGIN PASSWORD 'SCRAM-SHA-256\$4096:[\w+/=]+\$[\w+/=]+:[\w+/=]+'$/);
  expect(done.join()).not.toContain("secret-words");
  expect(done[2]).toMatch(/^GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES/);
  expect(done[3]).toBe('GRANT USAGE, UPDATE ON ALL SEQUENCES IN SCHEMA public TO "made_up"');
});

test("the verifier is the one of the example in RFC 7677", () => {
  // The password, salt and number of rounds of that example. Its server signature follows from this server key.
  const verifier = passwordVerifier("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"));
  expect(verifier).toBe("SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU=");
});

test("a user that exists keeps its password and gets the rights for new tables and every sequence", async () => {
  const { done, query } = fakeDatabase(["made_up"]);
  await prepareApiUser(query, "made_up", () => Promise.reject(new Error("not needed")));
  expect(done).toHaveLength(3);
  expect(done.slice(1).every((sql) => sql.startsWith("GRANT"))).toBe(true);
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
