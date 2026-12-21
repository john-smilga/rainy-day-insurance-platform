import { type DatabaseConfig, readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";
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
