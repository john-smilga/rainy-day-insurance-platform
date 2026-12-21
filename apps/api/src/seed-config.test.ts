import { expect, test } from "vitest";
import { readSeedConfig, SEED_LOCK_TIMEOUT_MS, seedClientSettings } from "./seed-config.js";

const API = "postgres://rainy_day_api:made-up@127.0.0.1:5999/made_up";
const MAIN = "postgres://rainy_day:made-up@127.0.0.1:5999/made_up";

test("signs in as the main user of the local database by default", () => {
  expect(readSeedConfig({})).toMatchObject({ kind: "local", host: "127.0.0.1", port: 5433, database: "rainy_day", user: "rainy_day" });
});

test("takes the main user of the same database as the API", () => {
  expect(readSeedConfig({ DATABASE_URL: API, MAIN_DATABASE_URL: MAIN })).toMatchObject({ port: 5999, database: "made_up", user: "rainy_day" });
});

test("refuses either address alone, before any default, also one that matches the default of the other", () => {
  expect(() => readSeedConfig({ DATABASE_URL: API })).toThrow("Set both DATABASE_URL and MAIN_DATABASE_URL, or neither.");
  expect(() => readSeedConfig({ MAIN_DATABASE_URL: MAIN })).toThrow("or neither");
  // The local defaults themselves, each set alone.
  expect(() => readSeedConfig({ DATABASE_URL: "postgres://rainy_day_api:rainy_day_api@127.0.0.1:5433/rainy_day" })).toThrow("or neither");
  expect(() => readSeedConfig({ MAIN_DATABASE_URL: "postgres://rainy_day:rainy_day@127.0.0.1:5433/rainy_day" })).toThrow("or neither");
});

test("takes two addresses of the same database with their two users", () => {
  expect(readSeedConfig({ DATABASE_URL: API, MAIN_DATABASE_URL: MAIN })).toMatchObject({ kind: "local", port: 5999, database: "made_up", user: "rainy_day" });
});

test("refuses two different databases, and the same user for both", () => {
  expect(() => readSeedConfig({ DATABASE_URL: API, MAIN_DATABASE_URL: "postgres://rainy_day:made-up@127.0.0.1:5999/other" })).toThrow("the same database");
  expect(() => readSeedConfig({ DATABASE_URL: MAIN, MAIN_DATABASE_URL: MAIN })).toThrow("main user");
});

test("its errors never show an address", () => {
  try {
    readSeedConfig({ DATABASE_URL: API });
  } catch (error) {
    expect(String(error)).not.toContain("made-up");
  }
});

test("the seed's connection waits at most 5 seconds for a lock, so a fill held up by one fails with 55P03 and runs again", () => {
  const settings = seedClientSettings(readSeedConfig({}));
  expect(SEED_LOCK_TIMEOUT_MS).toBe(5_000);
  expect(settings.lock_timeout).toBe(5_000);
  // A whole fill may take minutes; only a wait for a lock is cut short.
  expect(settings.query_timeout).toBe(5 * 60_000);
  expect(settings.user).toBe("rainy_day");
});
