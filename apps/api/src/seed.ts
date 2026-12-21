// Fills the database with made-up data. A command of its own: the API never does this. It signs in as the main user.

import pg from "pg";
import { errorCode } from "./database.js";
import { fillDatabase, readSize } from "./fill-database.js";
import { originalError, retryOnLock } from "./lock-retry.js";
import { log } from "./log.js";
import { readSeedConfig, seedClientSettings } from "./seed-config.js";

// Outside the block below: these errors name the setting that is wrong, and never its value.
const config = readSeedConfig(process.env);

/**
 * One whole fill, on a connection of its own. It is one transaction, so a fill that failed left nothing behind. A lock
 * not taken within the lock timeout fails the fill with 55P03, which runs it again.
 */
async function fillOnce(size: ReturnType<typeof readSize>) {
  const client = new pg.Client(seedClientSettings(config));
  try {
    await client.connect();
    return await fillDatabase((sql, values) => client.query(sql, values), size);
  } finally {
    await client.end().catch(() => undefined);
  }
}

try {
  const size = readSize(process.env);
  // A fill that only met a lock of someone else, a deadlock or a lock not taken in time, runs again.
  const { tenants, people, policies, claims, assignments, conditions, auditEntries } = await retryOnLock(() => fillOnce(size), {
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    onRetry: (attempt, code, waitMs) => log.warn({ event: "seed", code, attempt, waitMs }, "the seed met a lock and runs again"),
  });
  log.info({ event: "seed", tenants, people, policies, claims, assignments, conditions, auditEntries }, "filled the database");
} catch (error) {
  log.error({ event: "seed", code: errorCode(originalError(error)) }, "the database was not filled");
  process.exitCode = 1;
}
