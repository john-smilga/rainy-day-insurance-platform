import { readFileSync } from "node:fs";
import { Client, Pool, type PoolConfig } from "pg";
import type { DatabaseConfig } from "./database-config.js";
import type { Query } from "./fill-database.js";
import { createSecretReader, passwordFrom, type ReadSecret } from "./database-password.js";
import { log, outsideRequest } from "./log.js";

// The public certificates of the RDS servers in us-east-1, offered by AWS for download.
const RDS_CERTIFICATES = new URL("../certs/rds-us-east-1.pem", import.meta.url);

/** How long an answer about the database counts, so many visitors cause only a few questions. */
export const CHECK_LIFETIME_MS = 5_000;

/** What may be logged about an error. Its text can hold the address of the database. */
export function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const code = "code" in error ? error.code : undefined;
  if (typeof code === "string" && /^\w{1,60}$/.test(code)) return code;
  return /^\w{1,60}$/.test(error.name) ? error.name : "unknown";
}

export function logError(error: unknown): void {
  log.error({ event: "database_error", code: errorCode(error) }, "database error");
}

/** The password as it is now. */
export async function readPassword(config: DatabaseConfig, readSecret?: ReadSecret): Promise<string> {
  if (config.kind === "local") return config.password;
  return passwordFrom(await (readSecret ?? createSecretReader())(config.secretArn));
}

function connection(config: DatabaseConfig, readSecret: ReadSecret | undefined): PoolConfig {
  if (config.kind === "local") {
    const { host, port, database, user, password } = config;
    return { host, port, database, user, password, ssl: false };
  }
  const read = readSecret ?? createSecretReader();
  return {
    host: config.host,
    port: 5432,
    database: config.database,
    user: config.user,
    // Asked for each new connection, because a password can change. RDS changes the main user's every week.
    password: () => readPassword(config, read),
    ssl: { ca: readFileSync(RDS_CERTIFICATES, "utf8"), rejectUnauthorized: true },
  };
}

export function poolSettings(config: DatabaseConfig, readSecret?: ReadSecret): PoolConfig {
  return {
    ...connection(config, readSecret),
    max: 5,
    connectionTimeoutMillis: 3_000,
    query_timeout: 3_000,
    idleTimeoutMillis: 5 * 60_000,
    // Moves the API to a changed password soon.
    maxLifetimeSeconds: 10 * 60,
  };
}

/** The driver forgets a connection whose password could not be read, and leaves it open. This one closes it. */
class ClosingClient extends Client {
  override connect(): Promise<Client>;
  override connect(callback: ((error: Error) => void) | ((error: null, client: Client) => void)): void;
  override connect(callback?: (error: never, client: Client) => void): Promise<Client> | void {
    const connected = super.connect().catch((error: unknown) => {
      this.end().catch(logError);
      throw error;
    });
    if (!callback) return connected;
    const done = callback as (error: unknown, client?: Client) => void;
    connected.then(
      () => done(null, this),
      (error: unknown) => done(error),
    );
  }
}

export function createPool(settings: PoolConfig): Pool {
  const pool = new Pool({ Client: ClosingClient, ...settings });
  // Without a listener, a connection that breaks while nobody uses it would end the process.
  // It belongs to no request, although the one that opened the connection may have been long ago.
  pool.on("error", (error) => outsideRequest(() => logError(error)));
  return pool;
}

/** Runs a piece of work in one transaction: all of it is kept, or none of it. */
export type Transaction = <T>(work: (query: Query) => Promise<T>) => Promise<T>;

/** What a transaction needs of a connection the pool lends. */
type Lent = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
  release: (error?: Error | boolean) => void;
  on: (event: "error", listener: (error: Error) => void) => unknown;
  off: (event: "error", listener: (error: Error) => void) => unknown;
};

/**
 * Transactions on connections of this pool. A failure anywhere, the commit included, rolls everything back and passes
 * the failure on. A connection that broke while lent, or whose rollback failed, is closed instead of going back to the
 * pool.
 */
export function createTransaction(pool: { connect: () => Promise<Lent> }): Transaction {
  return async (work) => {
    const client = await pool.connect();
    // The pool listens to a connection only while it lies idle, so while lent an error it emits would end the process.
    let broken: Error | undefined;
    const onError = (error: Error) => {
      broken ??= error;
      logError(error);
    };
    client.on("error", onError);
    const release = (failed = false) => {
      // A broken connection keeps the listener, as it may still emit while it closes.
      if (broken !== undefined) return client.release(broken);
      client.off("error", onError);
      if (failed) client.release(true);
      else client.release();
    };
    try {
      await client.query("BEGIN");
      const result = await work((sql, values) => client.query(sql, values));
      await client.query("COMMIT");
      release();
      return result;
    } catch (error) {
      const rolledBack = broken === undefined && (await client.query("ROLLBACK").then(() => true, () => false));
      release(!rolledBack);
      throw error;
    }
  };
}

export type CheckDatabase = () => Promise<boolean>;

/** Says whether the database answers. Never fails, and asks at most once every few seconds. */
export function createDatabaseCheck(query: (sql: string) => Promise<unknown>, now: () => number = Date.now): CheckDatabase {
  let running: Promise<boolean> | undefined;
  let last: { answer: boolean; at: number } | undefined;

  async function ask(): Promise<boolean> {
    let answer = true;
    try {
      await query("SELECT 1");
    } catch (error) {
      logError(error);
      answer = false;
    }
    last = { answer, at: now() };
    return answer;
  }

  return async () => {
    if (last && now() - last.at < CHECK_LIFETIME_MS) return last.answer;
    running ??= ask().finally(() => {
      running = undefined;
    });
    return running;
  };
}
