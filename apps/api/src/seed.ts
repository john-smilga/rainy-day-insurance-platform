// Fills the database with made-up data. A command of its own: the API never does this.

import pg from "pg";
import { readDatabaseConfig } from "./database-config.js";
import { errorCode, poolSettings } from "./database.js";
import { fillDatabase, readSize } from "./fill-database.js";
import { log } from "./log.js";

const client = new pg.Client({ ...poolSettings(readDatabaseConfig(process.env)), query_timeout: 5 * 60_000 });

try {
  const size = readSize(process.env);
  await client.connect();
  const { tenants, people, policies, claims, assignments } = await fillDatabase((sql, values) => client.query(sql, values), size);
  log.info({ event: "seed", tenants, people, policies, claims, assignments }, "filled the database");
} catch (error) {
  log.error({ event: "seed", code: errorCode(error) }, "the database was not filled");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
