import { expect, test } from "vitest";
import { readMainDatabaseConfig } from "./database-config.js";
import { changePreviewDatabase, readPreviewAction, serverOf } from "./preview-databases.js";

async function change(database: string, action: "create" | "drop") {
  const done: string[] = [];
  await changePreviewDatabase(async (sql) => ({ rows: [done.push(sql)] }), database, action);
  return done;
}

test("a preview gets a new database, and none stays when it goes", async () => {
  expect(await change("pr_25", "create")).toEqual(['DROP DATABASE IF EXISTS "pr_25" WITH (FORCE)', 'CREATE DATABASE "pr_25"']);
  expect(await change("pr_25", "drop")).toEqual(['DROP DATABASE IF EXISTS "pr_25" WITH (FORCE)']);
});

test.each(["rainy_day", "postgres", "pr_", "pr_0", "pr_025", "pr_25x", "pr_123456"])("never touches %s", async (database) => {
  await expect(change(database, "drop")).rejects.toThrow("database of a preview");
  expect(() => serverOf({ ...readMainDatabaseConfig({}), database })).toThrow("database of a preview");
});

test("signs in to the database that always exists", () => {
  expect(serverOf({ ...readMainDatabaseConfig({}), database: "pr_25" })).toEqual({ ...readMainDatabaseConfig({}), database: "postgres" });
});

test("wants one of the two words", () => {
  expect(readPreviewAction("drop")).toBe("drop");
  for (const word of [undefined, "", "Create"]) expect(() => readPreviewAction(word)).toThrow("create or drop");
});
