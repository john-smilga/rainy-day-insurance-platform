// Brings the tables up to date and prepares the user of the API. A release runs it in a container of its own before
// the new API starts. It is the only thing that signs in as the main user. Running it again changes nothing.

import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import { errorCode, poolSettings, readPassword } from "./database.js";
import { log } from "./log.js";
import { checkSameDatabase, originalError, prepareApiUser } from "./migrations.js";

const TIME_LIMIT_MS = 5 * 60_000;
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
const client = new pg.Client({ ...poolSettings(main), query_timeout: TIME_LIMIT_MS });

try {
  await client.connect();
  // All missing files in one transaction, so a failure leaves the tables as they were.
  await migrate(drizzle(client), { migrationsFolder: FOLDER });
  await prepareApiUser((sql, values) => client.query(sql, values), api.user, () => readPassword(api));
  // Only a user that can sign in and read counts as ready.
  const asApi = new pg.Client(poolSettings(api));
  try {
    await asApi.connect();
    await asApi.query("SELECT 1 FROM tenants LIMIT 1");
  } finally {
    await asApi.end().catch(() => undefined);
  }
  log.info({ event: "migration" }, "the tables are up to date");
} catch (error) {
  log.error({ event: "migration", code: errorCode(originalError(error)) }, "the migration failed");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
