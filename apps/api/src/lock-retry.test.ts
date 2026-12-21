import { expect, test } from "vitest";
import { LOCK_ERRORS, MIGRATION_ATTEMPTS, originalError, retryOnLock, retryWaitMs } from "./lock-retry.js";
import { MigrationRefused } from "./migrations.js";

test("finds the error of the database inside the one of Drizzle", () => {
  const inner = new Error("made up");
  expect(originalError(new Error("Failed query", { cause: inner }))).toBe(inner);
  expect(originalError(inner)).toBe(inner);
});

/** A database error with this code, wrapped as Drizzle wraps it. */
const failedWith = (code: string) => new Error("Failed query", { cause: Object.assign(new Error("made up"), { code }) });

/** A run that fails with these errors, one per run, then gives "done"; and what the retry did meanwhile. */
function retried(errors: Error[]) {
  const waits: number[] = [];
  const retries: [number, string, number][] = [];
  let runs = 0;
  const run = async () => {
    const error = errors[runs];
    runs += 1;
    if (error !== undefined) throw error;
    return "done";
  };
  const result = retryOnLock(run, {
    wait: async (ms) => {
      waits.push(ms);
    },
    random: () => 0.5,
    onRetry: (attempt, code, waitMs) => retries.push([attempt, code, waitMs]),
  });
  return { result, waits, retries, runs: () => runs };
}

test.each(LOCK_ERRORS)("a run that met a lock with %s runs again, after a wait, and its answer counts", async (code) => {
  const { result, waits, retries, runs } = retried([failedWith(code), failedWith(code)]);
  await expect(result).resolves.toBe("done");
  expect(runs()).toBe(3);
  expect(waits).toEqual([500, 1_000]);
  expect(retries).toEqual([
    [1, code, 500],
    [2, code, 1_000],
  ]);
});

test.each(["23505", "42P01", "57014", "ECONNREFUSED"])("a run that failed with %s is never run again", async (code) => {
  const error = failedWith(code);
  const { result, waits, runs } = retried([error]);
  await expect(result).rejects.toBe(error);
  expect(runs()).toBe(1);
  expect(waits).toEqual([]);
});

test("a refusal of the migration is never run again", async () => {
  const refused = new MigrationRefused("The setup of the history is wrong: made up.");
  const { result, runs } = retried([refused]);
  await expect(result).rejects.toBe(refused);
  expect(runs()).toBe(1);
});

test("the retry gives up after the most runs with the last error as it was", async () => {
  const errors = Array.from({ length: MIGRATION_ATTEMPTS + 1 }, (_value, index) => failedWith(index % 2 === 0 ? "40P01" : "55P03"));
  const { result, waits, runs } = retried(errors);
  await expect(result).rejects.toBe(errors[MIGRATION_ATTEMPTS - 1]);
  expect(MIGRATION_ATTEMPTS).toBe(5);
  expect(runs()).toBe(5);
  expect(waits).toEqual([500, 1_000, 2_000, 4_000]);
});

test("the waits grow from about half a second, each a quarter shorter or longer at random", () => {
  expect([1, 2, 3, 4].map((attempt) => retryWaitMs(attempt, 0.5))).toEqual([500, 1_000, 2_000, 4_000]);
  expect(retryWaitMs(1, 0)).toBe(375);
  expect(retryWaitMs(1, 0.999_999)).toBe(625);
  expect(retryWaitMs(4, 0)).toBe(3_000);
});

