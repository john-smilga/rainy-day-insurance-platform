import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { release, rollback } from "./api.mjs";
import { CommandError, publicMessage } from "./common.mjs";
import { ENVIRONMENTS } from "./environments.mjs";
import { deployWeb } from "./web.mjs";

// The log of a run on GitHub is public, so nothing a program prints may reach it.
const onGitHub = process.env.GITHUB_ACTIONS === "true";

/**
 * Runs a program and returns what it printed. With `show`, its output goes to a person's terminal instead, and with
 * `ask` it can also put a question there.
 */
function run(program, args, { input, show = false, ask = false, timeoutMs = 60_000, env = {} } = {}) {
  const out = show && !onGitHub ? "inherit" : "pipe";
  const result = spawnSync(program, args, {
    input,
    env: { ...process.env, ...env },
    timeout: timeoutMs,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: [ask ? "inherit" : "pipe", out, out],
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
  attempt: process.env.GITHUB_RUN_ATTEMPT,
  /** What the staging job passed on to the production job. */
  staging: {
    commit: process.env.STAGING_COMMIT,
    attempt: process.env.STAGING_ATTEMPT,
    template: process.env.STAGING_TEMPLATE,
  },
  /** Passes values from the staging job on to the production job, with the attempt they belong to. */
  handOver(values) {
    const lines = Object.entries({ ...values, attempt: process.env.GITHUB_RUN_ATTEMPT }).map(([name, value]) => `${name}=${value}\n`);
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
  },
  temporaryFile: () => join(mkdtempSync(join(tmpdir(), "rainy-day-")), "file"),
  /** Takes only a path from `temporaryFile`, because it removes the folder made for it. */
  removeTemporaryFile: (path) => rmSync(dirname(path), { recursive: true, force: true }),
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
        "without-staging": { type: "boolean" },
        from: { type: "string" },
        to: { type: "string" },
        yes: { type: "boolean" },
      },
    });
    const [command, environment] = positionals;
    const given = Object.keys(values);
    const only = (...names) => given.every((name) => names.includes(name));
    // An option given twice would silently count with its last value.
    if (tokens.filter((token) => token.kind === "option").length !== given.length) return undefined;
    if (command === "environments" && positionals.length === 1 && only()) {
      return async () => {
        const { describeEnvironments } = await import("./cost.mjs");
        for (const line of describeEnvironments(io)) io.log(line);
      };
    }
    if (command === "preview-sweep" && positionals.length === 1 && only()) {
      return async () => (await import("./preview.mjs")).sweepPreviews(io);
    }
    if (command === "preview" || command === "preview-remove") {
      const [, number] = positionals;
      if (positionals.length !== 2 || !only() || !(/^[1-9][0-9]{0,4}$/.test(number) && Number(number) < 50_000)) return undefined;
      return async () => {
        const { makePreview, removePreview } = await import("./preview.mjs");
        await (command === "preview" ? makePreview : removePreview)(io, Number(number));
      };
    }
    const takesEnvironment = command === "release" || command === "web";
    if (positionals.length !== (takesEnvironment ? 2 : 1)) return undefined;
    if (takesEnvironment && !Object.hasOwn(ENVIRONMENTS, environment)) return undefined;
    const withoutStaging = values["without-staging"];
    if (withoutStaging && environment !== "production") return undefined;
    if (command === "release" && only("first-setup", "empty-account", "without-staging")) {
      const options = { firstSetup: values["first-setup"], emptyAccount: values["empty-account"], withoutStaging };
      if (options.firstSetup ? !withoutStaging : !options.emptyAccount) return () => release(io, environment, options);
    }
    if (command === "rollback" && only(...(onGitHub ? [] : ["from", "to"]))) {
      // On GitHub the two fields of the workflow arrive in the environment, empty when not filled in.
      const { ROLLBACK_FROM, ROLLBACK_TO } = process.env;
      if (given.some((name) => values[name] === "")) return undefined;
      const versions = onGitHub ? readVersions(ROLLBACK_FROM, ROLLBACK_TO) : readVersions(values.from, values.to);
      return versions && (() => rollback(io, versions));
    }
    if ((command === "up" || command === "down") && only("yes")) {
      // Loaded only here, so a release on GitHub does not depend on it.
      return async () => {
        const { buildEverything, destroyEverything } = await import("./everything.mjs");
        await (command === "up" ? buildEverything : destroyEverything)(io, { yes: values.yes });
      };
    }
    if (command === "web" && only("without-staging")) return () => deployWeb(io, environment, { withoutStaging });
  } catch {
    // An unknown option: the usage line says what is possible.
  }
  return undefined;
}

const command = readArguments();
if (!command) {
  console.error(
    "Usage: node infra/scripts/cli.mjs release <staging|production> [--first-setup [--empty-account] | --without-staging] | " +
      "rollback [--from <number> --to <number>] | web <staging|production> [--without-staging] | up [--yes] | down [--yes] | preview <number> | preview-remove <number> | preview-sweep | environments",
  );
  process.exit(1);
}

try {
  await command();
} catch (error) {
  if (onGitHub) console.error(publicMessage(error));
  else console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
