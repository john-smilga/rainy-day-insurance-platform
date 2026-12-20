// Fills the database with made-up data. A command of its own: the API never does this.

import pg from "pg";
import { readDatabaseConfig } from "./database-config.js";
import { errorCode, poolSettings } from "./database.js";
import { fillDatabase, readSize } from "./fill-database.js";

const client = new pg.Client({ ...poolSettings(readDatabaseConfig(process.env)), query_timeout: 5 * 60_000 });

try {
  const size = readSize(process.env);
  await client.connect();
  const { tenants, policies, claims } = await fillDatabase((sql, values) => client.query(sql, values), size);
  // eslint-disable-next-line no-console -- the result of the command
  console.log(`filled the database: ${tenants} tenants, ${policies} policies, ${claims} claims`);
} catch (error) {
  console.error(`the database was not filled: ${errorCode(error)}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
