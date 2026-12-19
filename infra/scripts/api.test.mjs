import assert from "node:assert/strict";
import { test } from "node:test";
import { push, withImageTag } from "./api.mjs";

const REPO = "registry.example.com/rainy-day-api";
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const VARIABLES = `image_tag    = "${OLD}"\nother     = "kept"\n`;

const service = (rolloutState = "COMPLETED") => ({
  status: "ACTIVE",
  deployments: [{ status: "PRIMARY", taskDefinition: "api:2", rolloutState }],
});

const TASK = { taskArn: "task-1", taskDefinitionArn: "api:2", lastStatus: "RUNNING", healthStatus: "HEALTHY" };

/** Fake programs around a healthy API. `answers` maps a command such as "ecs list-tasks" to a value or a function. */
function fakeIo(answers = {}) {
  const io = {
    calls: [],
    lines: [],
    variables: VARIABLES,
    images: new Set([OLD]),
    run(program, args, options = {}) {
      io.calls.push({ program, args, options });
      const key = program === "aws" ? args.slice(0, 2).join(" ") : `${program} ${args.find((a) => !a.startsWith("-"))}`;
      const defaults = {
        "git status": "",
        "git rev-parse": NEW,
        "terraform output": REPO,
        "docker build": "",
        "docker login": "",
        "docker push": () => {
          io.images.add(args.at(-1).split(":").at(-1));
          return "";
        },
        "ecr get-login-password": "made-up-password",
        "ecr describe-images": () => {
          const tag = args.find((a) => a.startsWith("imageTag=")).slice("imageTag=".length);
          if (!io.images.has(tag)) throw new Error("aws ecr failed. ImageNotFoundException");
          return {};
        },
        "ecs describe-services": { services: [service()] },
        "ecs describe-task-definition": { taskDefinition: { containerDefinitions: [{ image: `${REPO}:${OLD}` }] } },
        "ecs list-tasks": { taskArns: ["task-1"] },
        "ecs describe-tasks": { tasks: [TASK] },
      };
      const answer = key in answers ? answers[key] : defaults[key];
      if (answer === undefined) throw new Error(`unexpected command: ${key}`);
      const value = typeof answer === "function" ? answer(args) : answer;
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    log: (line) => io.lines.push(line),
    readVariables: () => io.variables,
    writeVariables: (text) => {
      io.variables = text;
    },
  };
  return io;
}

const fails = (message) => () => {
  throw new Error(message);
};
const ran = (io, program, word) => io.calls.filter((c) => c.program === program && c.args.includes(word));
const output = (io) => io.lines.join("\n");

test("push refuses uncommitted changes", async () => {
  const io = fakeIo({ "git status": " M README.md" });
  await assert.rejects(push(io), /uncommitted/);
  assert.equal(ran(io, "docker", "build").length, 0);
});

test("push builds for ARM, uploads, and changes only the image tag", async () => {
  const io = fakeIo();
  await push(io);
  assert.ok(ran(io, "docker", "build")[0].args.includes("linux/arm64"));
  assert.equal(ran(io, "docker", "push").length, 1);
  assert.equal(io.variables, `image_tag = "${NEW}"\nother     = "kept"\n`);
  assert.match(output(io), new RegExp(`roll back, set image_tag to ${OLD}`));
});

test("push hands the registry password over on standard input only", async () => {
  const io = fakeIo();
  await push(io);
  assert.equal(ran(io, "docker", "login")[0].options.input, "made-up-password");
  assert.ok(io.calls.every((c) => !c.args.includes("made-up-password")));
  assert.doesNotMatch(output(io), /made-up-password/);
});

test("push skips the build when the image exists", async () => {
  const io = fakeIo();
  io.images.add(NEW);
  await push(io);
  assert.equal(ran(io, "docker", "build").length, 0);
  assert.match(io.variables, new RegExp(NEW));
});

test("a failed push leaves the variable file unchanged", async () => {
  const io = fakeIo({
    "docker push": () => {
      throw new Error("docker push failed.");
    },
  });
  await assert.rejects(push(io), /docker push failed/);
  assert.equal(io.variables, VARIABLES);
});

test("push stops on an AWS error other than a missing image", async () => {
  const io = fakeIo({
    "ecr describe-images": () => {
      throw new Error("aws ecr failed. AccessDeniedException");
    },
  });
  await assert.rejects(push(io), /AccessDenied/);
  assert.equal(io.variables, VARIABLES);
});

test("two pushes before one apply still name the released tag", async () => {
  let head = NEW;
  const io = fakeIo({ "git rev-parse": () => head });
  await push(io);
  head = "cccccccccccc";
  io.lines = [];
  await push(io);
  assert.match(output(io), new RegExp(`set image_tag to ${OLD}`));
});

for (const [name, answer] of [
  ["cluster", fails("aws ecs failed. ClusterNotFoundException")],
  ["service", { services: [], failures: [{ reason: "MISSING" }] }],
  ["service that was deleted", { services: [{ status: "INACTIVE" }] }],
]) {
  test(`the first push works without a ${name}`, async () => {
    const io = fakeIo({ "ecs describe-services": answer });
    await push(io);
    assert.equal(ran(io, "docker", "push").length, 1);
    assert.match(io.variables, new RegExp(NEW));
    assert.match(output(io), /no proven earlier version/);
  });
}

for (const [name, answer] of [
  ["a refused request", fails("aws ecs failed. AccessDeniedException")],
  ["another failure", { services: [], failures: [{ reason: "made-up reason" }] }],
  ["an empty answer", { services: [], failures: [] }],
]) {
  test(`push uploads nothing after ${name} about the service`, async () => {
    const io = fakeIo({ "ecs describe-services": answer });
    await assert.rejects(push(io));
    assert.equal(ran(io, "docker", "push").length, 0);
    assert.equal(io.variables, VARIABLES);
  });
}

test("push does not call a released version proven when no healthy task runs it", async () => {
  const io = fakeIo({ "ecs list-tasks": { taskArns: [] } });
  await push(io);
  assert.doesNotMatch(output(io), /To roll back/);
  assert.match(output(io), new RegExp(`${OLD}, but no healthy task`));
});

test("a push during an unfinished deployment names no rollback tag and still uploads", async () => {
  const io = fakeIo({ "ecs describe-services": { services: [service("IN_PROGRESS")] } });
  await push(io);
  assert.match(output(io), /no proven earlier version/);
  assert.equal(ran(io, "docker", "push").length, 1);
});

test("the image tag is added when the variable file has none", () => {
  assert.equal(withImageTag('other = "x"', NEW), `other = "x"\nimage_tag = "${NEW}"\n`);
});

for (const [name, answer] of [
  ["a missing output", fails('terraform output failed. Output "repository_url" not found')],
  ["an empty answer", ""],
  ["a failed sign-in", fails("terraform output failed. No valid credential sources found")],
  ["a missing terraform init", fails("terraform output failed. Backend initialization required")],
]) {
  test(`push builds nothing after ${name}`, async () => {
    const io = fakeIo({ "terraform output": answer });
    await assert.rejects(push(io), /repository_url[\s\S]*AWS sign-in[\s\S]*init/);
    assert.equal(ran(io, "docker", "build").length, 0);
    assert.equal(io.variables, VARIABLES);
  });
}
