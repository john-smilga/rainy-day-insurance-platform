import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { escapeIdentifier, escapeLiteral } from "pg";
import type { DatabaseConfig } from "./database-config.js";
import type { Query } from "./fill-database.js";

/** What PostgreSQL stores instead of a password (SCRAM, RFC 5803), so the password itself is never in SQL or in its log. */
export function passwordVerifier(password: string, salt: Buffer = randomBytes(16), rounds = 4096): string {
  const salted = pbkdf2Sync(password, salt, rounds, 32, "sha256");
  const key = (name: string) => createHmac("sha256", salted).update(name).digest();
  const storedKey = createHash("sha256").update(key("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${rounds}:${salt.toString("base64")}$${storedKey}:${key("Server Key").toString("base64")}`;
}

/**
 * Makes the user of the API when it is missing, and lets it read and write rows of every table there is now. It may also
 * take the next number of every identity column and move it, which the seed does after giving its own ids. Naming no
 * sequence, this works on a database migrated only up to an older migration too. It cannot change tables or read which
 * migrations ran.
 */
export async function prepareApiUser(query: Query, user: string, readPassword: () => Promise<string>): Promise<void> {
  const name = escapeIdentifier(user);
  const { rows } = await query("SELECT 1 FROM pg_roles WHERE rolname = $1", [user]);
  // PostgreSQL takes no parameters here.
  if (rows.length === 0) await query(`CREATE ROLE ${name} LOGIN PASSWORD ${escapeLiteral(passwordVerifier(await readPassword()))}`);
  await query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${name}`);
  await query(`GRANT USAGE, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${name}`);
}

/** Stops a mix-up of addresses, such as a local one set for only one of the two users. */
export function checkSameDatabase(main: DatabaseConfig, api: DatabaseConfig): void {
  const place = (config: DatabaseConfig) => [config.kind, config.host, config.kind === "local" ? config.port : 5432, config.database].join(" ");
  if (place(main) !== place(api)) throw new Error("DATABASE_URL and MAIN_DATABASE_URL must lead to the same database.");
  if (main.user === api.user) throw new Error("The API must not use the main user of the database.");
}

/** Drizzle wraps the error of the database in one of its own, whose text holds the SQL. */
export function originalError(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined ? error.cause : error;
}
