import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { push } from "./api.mjs";
import { deployWeb } from "./web.mjs";

const VARIABLES = "infra/terraform.tfvars";
const COMMANDS = { push, web: deployWeb };

/** Runs a program and returns what it printed. With `show`, its output goes to the terminal instead. */
function run(program, args, { input, show = false, timeoutMs = 60_000 } = {}) {
  const out = show ? "inherit" : "pipe";
  const result = spawnSync(program, args, {
    input,
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", out, out],
  });
  if (result.error?.code === "ETIMEDOUT") throw new Error(`${program} ${args[0]} took too long.`);
  if (result.error) throw new Error(`${program} could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${program} ${args[0]} failed. ${(result.stderr ?? "").trim()}`.trim());
  }
  return (result.stdout ?? "").trim();
}

const command = COMMANDS[process.argv[2]];
if (!command) {
  console.error("Usage: node infra/scripts/cli.mjs push|web");
  process.exit(1);
}

try {
  await command({
    run,
    fetch,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
    readVariables: () => readFileSync(VARIABLES, "utf8"),
    listFiles: (folder) =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/")),
    readText: (path) => readFileSync(path, "utf8"),
    writeVariables: (text) => writeFileSync(VARIABLES, text),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
