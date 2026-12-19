import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { release, rollback } from "./api.mjs";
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
  startedByMerge: onGitHub && process.env.GITHUB_EVENT_NAME === "push",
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

/** Both versions, neither, or nothing when the input is wrong. */
function readVersions(from, to) {
  if (!from && !to) return {};
  if (![from, to].every((value) => /^[1-9][0-9]{0,8}$/.test(value ?? ""))) return undefined;
  return { from: Number(from), to: Number(to) };
}

function readArguments() {
  try {
    const { positionals, values, tokens } = parseArgs({
      tokens: true,
      allowPositionals: true,
      options: {
        "first-setup": { type: "boolean" },
        "empty-account": { type: "boolean" },
        from: { type: "string" },
        to: { type: "string" },
      },
    });
    const [command] = positionals;
    const given = Object.keys(values);
    const only = (...names) => given.every((name) => names.includes(name));
    if (positionals.length !== 1) return undefined;
    // An option given twice would silently count with its last value.
    if (tokens.filter((token) => token.kind === "option").length !== given.length) return undefined;
    if (command === "release" && only("first-setup", "empty-account")) {
      const options = { firstSetup: values["first-setup"], emptyAccount: values["empty-account"] };
      if (options.firstSetup || !options.emptyAccount) return () => release(io, options);
    }
    if (command === "rollback" && only(...(onGitHub ? [] : ["from", "to"]))) {
      // On GitHub the two fields of the workflow arrive in the environment, empty when not filled in.
      const { ROLLBACK_FROM, ROLLBACK_TO } = process.env;
      if (given.some((name) => values[name] === "")) return undefined;
      const versions = onGitHub ? readVersions(ROLLBACK_FROM, ROLLBACK_TO) : readVersions(values.from, values.to);
      return versions && (() => rollback(io, versions));
    }
    if (command === "web" && given.length === 0) return () => deployWeb(io);
  } catch {
    // An unknown option: the usage line says what is possible.
  }
  return undefined;
}

const command = readArguments();
if (!command) {
  console.error("Usage: node infra/scripts/cli.mjs release [--first-setup [--empty-account]] | rollback [--from <number> --to <number>] | web");
  process.exit(1);
}

try {
  await command();
} catch (error) {
  if (onGitHub) console.error(publicMessage(error));
  else console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
