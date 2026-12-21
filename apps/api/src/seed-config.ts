import type { PoolConfig } from "pg";
import { type DatabaseConfig, readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
import { poolSettings } from "./database.js";
import { checkSameDatabase } from "./migrations.js";

/**
 * Where the seed signs in: the main user of the database the API uses, the only one who may empty the tables and the
 * history. Both addresses must lead to the same database, so an address set for only one of them stops the seed
 * instead of emptying another database. The errors name the setting, never its value.
 */
export function readSeedConfig(env: Record<string, string | undefined>): DatabaseConfig {
  // Before any default, so one address set alone never meets the default of the other.
  if ((env.DATABASE_URL === undefined) !== (env.MAIN_DATABASE_URL === undefined)) {
    throw new Error("Set both DATABASE_URL and MAIN_DATABASE_URL, or neither.");
  }
  const main = readMainDatabaseConfig(env);
  checkSameDatabase(main, readDatabaseConfig(env));
  return main;
}

/** The longest a whole fill may take. */
export const SEED_TIME_LIMIT_MS = 5 * 60_000;

/**
 * A statement of the seed that waits this long for a lock fails with 55P03, and the whole fill runs again, instead of
 * queueing behind a long reader or writer and holding up everyone behind it.
 */
export const SEED_LOCK_TIMEOUT_MS = 5_000;

/** The settings of the seed's own connection: those of every connection, with the seed's time limit and lock timeout. */
export function seedClientSettings(config: DatabaseConfig): PoolConfig {
  return { ...poolSettings(config), query_timeout: SEED_TIME_LIMIT_MS, lock_timeout: SEED_LOCK_TIMEOUT_MS };
}
