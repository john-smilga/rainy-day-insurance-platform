import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandError } from "./common.mjs";
import { buildEverything, destroyEverything, fillDatabase } from "./everything.mjs";

const COMMIT = "b".repeat(40);

/** A computer on the newest main. Every command that changes something is written down. */
function fakeComputer({ runs = [], failAt, onGitHub = false, branch = "main" } = {}) {
  const done = [];
  let clock = 0;
  const answer = (program, args) => {
    const words = args.join(" ");
    if (program === "git") {
      if (args[0] === "status") return "";
      if (args[0] === "ls-remote") return `${COMMIT}\trefs/heads/main`;
      return args.includes("--abbrev-ref") ? branch : COMMIT;
    }
    if (program === "gh" && args[0] === "run") return JSON.stringify(runs);
    if (args.includes("output")) return "made-up-bucket";
    done.push([program, args]);
    if (failAt && `${program} ${words}`.includes(failAt)) throw new CommandError(program, args, "failed");
    return "";
  };
  const io = {
    onGitHub,
    run: (program, args, options) => {
      if (program === "terraform" && !args.includes("output")) assert.ok(options.ask && options.show && options.timeoutMs > 60 * 60_000);
      return answer(program, args);
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: () => {},
  };
  return { io, done };
}

test("down lets Terraform ask, or answers for a person who said yes", () => {
  for (const [options, expected] of [[{}, ["-chdir=infra", "destroy"]], [{ yes: true }, ["-chdir=infra", "destroy", "-auto-approve"]]]) {
    const { io, done } = fakeComputer({ runs: [{ status: "completed" }] });
    destroyEverything(io, options);
    assert.deepEqual(done, [["terraform", expected]]);
  }
});

test("neither begins on GitHub or while a release runs or waits", async () => {
  for (const [world, message] of [
    [{ onGitHub: true }, /person's computer/],
    [{ runs: [{ status: "completed" }, { status: "waiting" }] }, /release or a rollback/],
    [{ runs: [{ status: "in_progress" }] }, /release or a rollback/],
  ]) {
    const { io, done } = fakeComputer(world);
    assert.throws(() => destroyEverything(io), message);
    await assert.rejects(buildEverything(io), message);
    assert.deepEqual(done, []);
  }
});

test("up builds only the newest main", async () => {
  const { io, done } = fakeComputer({ branch: "feature/made-up" });
  await assert.rejects(buildEverything(io), /only main/);
  assert.deepEqual(done, []);
});

test("up stops at the first failure, before anything that needs it", async () => {
  const { io, done } = fakeComputer({ failAt: "terraform -chdir=infra apply" });
  await assert.rejects(buildEverything(io, { yes: true }), /terraform .* failed/);
  assert.equal(done.length, 1);
  const [, args] = done[0];
  assert.deepEqual(args.slice(0, 3), ["-chdir=infra", "apply", "-auto-approve"]);
  assert.ok(args.includes("-target=aws_ecs_task_definition.api"));
});

/** The steps that have tests of their own. Only their order matters here. */
function fakeSteps(done, { states = {}, withPage = [] } = {}) {
  const note = (name, answer) => async (_io, environment, options) => {
    done.push([name, environment, ...(options ? [options] : [])]);
    return answer?.(environment);
  };
  return {
    stateOfApi: (_io, name) => states[name] ?? "missing",
    release: note("release", (name) => `version-of-${name}`),
    fillDatabase: note("fill"),
    hasPage: async (_io, name) => withPage.includes(name),
    deployWeb: note("web"),
    siteChecks: (name) => [{ name: "made up", run: async () => done.push(["check", name]) }],
  };
}
const shortened = (done) =>
  done
    .filter(([program, args]) => program !== "terraform" || args.includes("apply"))
    .map(([program, args]) => (program === "terraform" ? args.find((word) => /^-target|^api_/.test(word)) : program === "gh" ? `tell GitHub ${args[4]}` : `${program} ${args}`));

test("up from nothing: databases, versions, the rest, then data and web app, staging first", async () => {
  const { io, done } = fakeComputer();
  await buildEverything(io, {}, fakeSteps(done));
  assert.deepEqual(shortened(done), [
    "-target=aws_ecs_task_definition.api",
    "release staging",
    "release production",
    'api_task_definitions={"staging":"version-of-staging","production":"version-of-production"}',
    "tell GitHub staging", "fill staging", "web staging",
    "tell GitHub production", "fill production", "web production",
    "check staging", "check production",
  ]);
});

test("up again goes on where something is missing", async () => {
  const { io, done } = fakeComputer();
  await buildEverything(io, {}, fakeSteps(done, { states: { staging: "working", production: "failed" }, withPage: ["staging"] }));
  const releases = done.filter(([name]) => name === "release");
  assert.deepEqual(releases, [
    ["release", "production", { firstSetup: true, emptyAccount: true }],
    ["release", "staging", { withoutStaging: false }],
  ]);
  assert.deepEqual(done.filter(([name]) => name === "web").map(([, name]) => name), ["production"]);
  const applied = done.filter(([program, args]) => program === "terraform" && args.includes("apply"));
  assert.ok(applied.at(-1)[1].includes('-replace=aws_ecs_service.api["production"]'));
  assert.ok(applied.every(([, args]) => args.includes("staging_enabled=true")));
});

function fakeCluster(exitCode) {
  const asked = [];
  const network = { awsvpcConfiguration: { subnets: ["subnet-made-up"], assignPublicIp: "DISABLED" } };
  let looks = 0;
  const run = (_program, args) => {
    asked.push(args);
    if (args[1] === "describe-services") return JSON.stringify({ services: [{ taskDefinition: "api:7", networkConfiguration: network }] });
    if (args[1] === "run-task") return JSON.stringify({ tasks: [{ taskArn: "task-made-up" }] });
    looks += 1;
    return JSON.stringify({ tasks: [looks < 3 ? { lastStatus: "RUNNING" } : { lastStatus: "STOPPED", containers: [{ exitCode }] }] });
  };
  return { asked, network, io: { run, now: () => 0, sleep: async () => {}, log: () => {} } };
}

test("the data comes from a container with the version and the private network of the API", async () => {
  const { asked, network, io } = fakeCluster(0);
  await fillDatabase(io, "staging");
  const started = asked.find((args) => args[1] === "run-task");
  const after = (name) => started[started.indexOf(name) + 1];
  assert.equal(after("--task-definition"), "api:7");
  assert.ok(started.includes("key=Environment,value=staging"));
  assert.deepEqual(JSON.parse(after("--network-configuration")), network);
  assert.deepEqual(JSON.parse(after("--overrides")).containerOverrides[0].command, ["node", "dist/seed.js"]);
});

test("a container that ends badly, or does not say how, is a failure", async () => {
  for (const exitCode of [1, undefined]) await assert.rejects(fillDatabase(fakeCluster(exitCode).io, "staging"), /was not filled/);
});
