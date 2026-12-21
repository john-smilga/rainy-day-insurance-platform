// Fills the database with made-up data. A command of its own: the API never does this. It signs in as the main user.

import pg from "pg";
import { errorCode, poolSettings } from "./database.js";
import { fillDatabase, readSize } from "./fill-database.js";
import { log } from "./log.js";
import { readSeedConfig } from "./seed-config.js";

// Outside the block below: these errors name the setting that is wrong, and never its value.
const client = new pg.Client({ ...poolSettings(readSeedConfig(process.env)), query_timeout: 5 * 60_000 });

try {
  const size = readSize(process.env);
  await client.connect();
  const { tenants, people, policies, claims, assignments, conditions, auditEntries } = await fillDatabase((sql, values) => client.query(sql, values), size);
  log.info({ event: "seed", tenants, people, policies, claims, assignments, conditions, auditEntries }, "filled the database");
} catch (error) {
  log.error({ event: "seed", code: errorCode(error) }, "the database was not filled");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
