// Brings the tables up to date and prepares the user of the API. A release runs it in a container of its own before
// the new API starts. Running it again changes nothing.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import { errorCode, poolSettings, readPassword } from "./database.js";
import { log } from "./log.js";
import {
  auditMigrationMoment,
  checkAuditSetup,
  conditionMigrationMoment,
  evidenceMigrationMoment,
  checkSameDatabase,
  MigrationRefused,
  newestMigration,
  noteMigrationMoment,
  originalError,
  outboxMigrationMoment,
  prepareApiUser,
  refuseNewerDatabase,
  retryOnLock,
} from "./migrations.js";

const TIME_LIMIT_MS = 5 * 60_000;
// A statement that waits this long for a lock fails, and the whole run starts again, instead of queueing behind a long
// reader and holding up everyone behind it.
const LOCK_TIMEOUT_MS = 5_000;
const FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

// The release waits longer than this, so nothing still runs when it gives up.
setTimeout(() => {
  log.error({ event: "migration" }, "the migration took too long");
  process.exit(1);
}, TIME_LIMIT_MS).unref();

// Outside the block below: these errors name the setting that is wrong, and never its value.
const main = readMainDatabaseConfig(process.env);
const api = readDatabaseConfig(process.env);
checkSameDatabase(main, api);
const journal: unknown = JSON.parse(readFileSync(`${FOLDER}/meta/_journal.json`, "utf8"));
const newestFile = newestMigration(journal);
const auditMigration = auditMigrationMoment(journal);
const conditionMigration = conditionMigrationMoment(journal);
const evidenceMigration = evidenceMigrationMoment(journal);
const noteMigration = noteMigrationMoment(journal);
const outboxMigration = outboxMigrationMoment(journal);
/** One whole run: the tables in one transaction, then the rights in another, then the checks. */
async function migrateOnce(): Promise<void> {
  const client = new pg.Client({ ...poolSettings(main), query_timeout: TIME_LIMIT_MS, lock_timeout: LOCK_TIMEOUT_MS });
  try {
    await client.connect();
    const query = (sql: string, values?: unknown[]) => client.query(sql, values);
    // An older version would give the API's user back what a newer one took away, so it touches nothing.
    await refuseNewerDatabase(query, newestFile);
    // All missing files in one transaction, so a failure leaves the tables as they were.
    await migrate(drizzle(client), { migrationsFolder: FOLDER });
    await prepareApiUser(query, api.user, () => readPassword(api));
    // A wrong answer stops the release before the new API starts.
    await checkAuditSetup(query, api.user, auditMigration, conditionMigration, evidenceMigration, noteMigration, outboxMigration);
    // Only a user that can sign in and read counts as ready.
    const asApi = new pg.Client(poolSettings(api));
    try {
      await asApi.connect();
      await asApi.query("SELECT 1 FROM tenants LIMIT 1");
    } finally {
      await asApi.end().catch(() => undefined);
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

try {
  // A run that only met a lock of the API that still runs, a deadlock or a lock not taken in time, runs again.
  await retryOnLock(migrateOnce, {
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    onRetry: (attempt, code, waitMs) => log.warn({ event: "migration", code, attempt, waitMs }, "the migration met a lock and runs again"),
  });
  log.info({ event: "migration" }, "the tables are up to date");
} catch (error) {
  // Only these name a rule, never a value; any other text could hold the address of the database.
  if (error instanceof MigrationRefused) log.error({ event: "migration", code: "refused" }, error.message);
  else log.error({ event: "migration", code: errorCode(originalError(error)) }, "the migration failed");
  process.exitCode = 1;
}
