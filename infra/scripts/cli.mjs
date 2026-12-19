import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { release } from "./api.mjs";
import { CommandError, publicMessage } from "./common.mjs";
import { deployWeb } from "./web.mjs";

// The log of a run on GitHub is public, so nothing a program prints may reach it.
const onGitHub = process.env.GITHUB_ACTIONS === "true";

/** Runs a program and returns what it printed. With `show`, its output goes to a person's terminal instead. */
function run(program, args, { input, show = false, timeoutMs = 60_000 } = {}) {
  const out = show && !onGitHub ? "inherit" : "pipe";
  const result = spawnSync(program, args, {
    input,
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", out, out],
  });
  if (result.error?.code === "ETIMEDOUT") throw new CommandError(program, args, "took too long");
  if (result.error) throw new CommandError(program, args, "could not be run", result.error.message);
  if (result.status !== 0) throw new CommandError(program, args, "failed", result.stderr ?? "");
  return (result.stdout ?? "").trim();
}

const io = {
  run,
  fetch,
  onGitHub,
  webBucket: process.env.WEB_BUCKET,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (line) => console.log(line),
  listFiles: (folder) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/")),
  readBytes: (path) => readFileSync(path),
};

function readArguments() {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { "first-setup": { type: "boolean" }, "empty-account": { type: "boolean" } },
    });
    const [command] = positionals;
    const options = { firstSetup: values["first-setup"], emptyAccount: values["empty-account"] };
    if (positionals.length !== 1) return undefined;
    if (command === "release" && (options.firstSetup || !options.emptyAccount)) return () => release(io, options);
    if (command === "web" && Object.keys(values).length === 0) return () => deployWeb(io);
  } catch {
    // An unknown option: the usage line says what is possible.
  }
  return undefined;
}

const command = readArguments();
if (!command) {
  console.error("Usage: node infra/scripts/cli.mjs release [--first-setup [--empty-account]] | web");
  process.exit(1);
}

try {
  await command();
} catch (error) {
  if (onGitHub) console.error(publicMessage(error));
  else console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
