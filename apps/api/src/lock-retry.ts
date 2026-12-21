// Runs a piece of work again when it only met a lock of someone else. The migration and the seed use it.

import { errorCode } from "./database.js";

/** Drizzle wraps the error of the database in one of its own, whose text holds the SQL. */
export function originalError(error: unknown): unknown {
  return error instanceof Error && error.cause !== undefined ? error.cause : error;
}

/** The errors of a migration run that only met a lock of someone else: a deadlock, or a lock not taken in time. */
export const LOCK_ERRORS = ["40P01", "55P03"] as const;

/** The most runs of a migration, the first included. */
export const MIGRATION_ATTEMPTS = 5;

/** The wait before run `attempt` + 1: about 0.5, 1, 2 and 4 seconds, each a quarter shorter or longer at random. */
export const retryWaitMs = (attempt: number, random: number) => Math.round(500 * 2 ** (attempt - 1) * (0.75 + random * 0.5));

export type RetrySettings = {
  /** Waits this many milliseconds. */
  wait: (ms: number) => Promise<void>;
  /** A number from 0 up to 1. */
  random: () => number;
  /** A run that met a lock is about to run again. */
  onRetry: (attempt: number, code: string, waitMs: number) => void;
};

/**
 * Runs `run` again when it failed only because of a lock, up to the most runs, after a growing wait. Every run of the
 * migration changes the tables in one transaction and the rights in another, and the seed fills in one transaction, so
 * a failed run leaves nothing behind. Any other error, and a lock error of the last run, is given back as it was.
 */
export async function retryOnLock<T>(run: () => Promise<T>, { wait, random, onRetry }: RetrySettings): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const code = errorCode(originalError(error));
      if (attempt >= MIGRATION_ATTEMPTS || !LOCK_ERRORS.some((lockError) => lockError === code)) throw error;
      const waitMs = retryWaitMs(attempt, random());
      onRetry(attempt, code, waitMs);
      await wait(waitMs);
    }
  }
}
