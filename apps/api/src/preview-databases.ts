import { escapeIdentifier } from "pg";
import type { DatabaseConfig } from "./database-config.js";
import type { Query } from "./fill-database.js";

export type PreviewAction = "create" | "drop";

// Staging's own database is on the same server, so no other name may get through.
const PREVIEW_DATABASE = /^pr_[1-9]\d{0,4}$/;

export function readPreviewAction(value: string | undefined): PreviewAction {
  if (value === "create" || value === "drop") return value;
  throw new Error("Say create or drop.");
}

/** The same server and user, signed in to the database that always exists. Nobody can drop the one they are in. */
export function serverOf(config: DatabaseConfig): DatabaseConfig {
  if (!PREVIEW_DATABASE.test(config.database)) throw new Error("DATABASE_NAME must be the database of a preview.");
  return { ...config, database: "postgres" };
}

/** Drops the database of a preview, and makes it new and empty unless it should only go. */
export async function changePreviewDatabase(query: Query, database: string, action: PreviewAction): Promise<void> {
  if (!PREVIEW_DATABASE.test(database)) throw new Error("DATABASE_NAME must be the database of a preview.");
  const name = escapeIdentifier(database);
  // "Force" ends the connections of a container that is still stopping.
  await query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  if (action === "create") await query(`CREATE DATABASE ${name}`);
}
