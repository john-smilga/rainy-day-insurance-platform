// Makes the database of a preview new and empty, or drops it: node dist/preview-database.js create
// A container of its own runs it on the server of staging, while no API of the preview runs.

import pg from "pg";
import { readMainDatabaseConfig } from "./database-config.js";
import { errorCode, poolSettings } from "./database.js";
import { log } from "./log.js";
import { changePreviewDatabase, readPreviewAction, serverOf } from "./preview-databases.js";

// Outside the block below: these errors never hold a private value.
const action = readPreviewAction(process.argv[2]);
const preview = readMainDatabaseConfig(process.env);
const client = new pg.Client({ ...poolSettings(serverOf(preview)), query_timeout: 2 * 60_000 });

try {
  await client.connect();
  await changePreviewDatabase((sql, values) => client.query(sql, values), preview.database, action);
  log.info({ event: "preview_database", action }, action === "create" ? "the database of the preview is new" : "the database of the preview is gone");
} catch (error) {
  log.error({ event: "preview_database", action, code: errorCode(error) }, "the database of the preview was not changed");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
