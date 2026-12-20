import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commitOfPage } from "./web.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The page of a real build, made in a folder of its own. */
function buildPage(commit) {
  const folder = mkdtempSync(join(tmpdir(), "web-build-"));
  try {
    const { COMMIT: _other, ...env } = process.env;
    const args = ["--filter", "@rainy-day/web", "exec", "vite", "build", "--outDir", folder, "--emptyOutDir", "--logLevel", "error"];
    const result = spawnSync("pnpm", args, { cwd: ROOT, encoding: "utf8", env: { ...env, ...(commit ? { COMMIT: commit } : {}) } });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(folder, "index.html"), "utf8");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a real build writes the commit into the page the way a release reads it", () => {
  const commit = "c0ffee".padEnd(40, "0");
  assert.equal(commitOfPage(buildPage(commit)), commit);
  assert.equal(commitOfPage(buildPage()), undefined);
});
