import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { push, turnOff, turnOn } from "./api.mjs";

const VARIABLES = "infra/terraform.tfvars";
const COMMANDS = { push, on: turnOn, off: turnOff };

/**
 * Runs a program and returns what it printed. With `show`, its output goes to the terminal instead.
 * With `interactive`, the program also reads from the terminal, so it can ask a question.
 */
function run(program, args, { input, show = false, interactive = false, timeoutMs = 60_000 } = {}) {
  const out = show || interactive ? "inherit" : "pipe";
  const result = spawnSync(program, args, {
    input,
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: [interactive ? "inherit" : "pipe", out, out],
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
  console.error("Usage: node infra/scripts/cli.mjs push|on|off [--yes]");
  process.exit(1);
}

try {
  await command({
    run,
    yes: process.argv.includes("--yes"),
    fetch,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
    readVariables: () => readFileSync(VARIABLES, "utf8"),
    writeVariables: (text) => writeFileSync(VARIABLES, text),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
