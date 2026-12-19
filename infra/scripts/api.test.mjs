import assert from "node:assert/strict";
import { test } from "node:test";
import { push, turnOff, turnOn, withImageTag } from "./api.mjs";

const REPO = "registry.example.com/rainy-day-api";
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const VARIABLES = `image_tag    = "${OLD}"\nallowed_cidr = "203.0.113.10/32"\n`;

const service = (overrides = {}) => ({
  status: "ACTIVE",
  desiredCount: 1,
  runningCount: 1,
  pendingCount: 0,
  deployments: [{ status: "PRIMARY", taskDefinition: "api:2", rolloutState: "COMPLETED" }],
  events: [{ message: "made-up event" }],
  ...overrides,
});

const deployment = (taskDefinition, rolloutState) => ({
  deployments: [{ status: "PRIMARY", taskDefinition, rolloutState }],
});

const task = (overrides = {}) => ({
  taskArn: "task-1",
  taskDefinitionArn: "api:2",
  lastStatus: "RUNNING",
  healthStatus: "HEALTHY",
  attachments: [{ details: [{ name: "networkInterfaceId", value: "eni-1" }] }],
  ...overrides,
});

/** Fake programs. `answers` maps a command such as "ecs list-tasks" to a value or a function. */
function fakeIo(answers = {}) {
  let clock = 0;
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
        "terraform output": args.at(-1) === "repository_url" ? REPO : "api:2",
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
        "ecs update-service": {},
        "ecs list-tasks": { taskArns: ["task-1"] },
        "ecs describe-tasks": { tasks: [task()] },
        "ec2 describe-network-interfaces": { NetworkInterfaces: [{ Association: { PublicIp: "203.0.113.20" } }] },
      };
      const answer = key in answers ? answers[key] : defaults[key];
      if (answer === undefined) throw new Error(`unexpected command: ${key}`);
      const value = typeof answer === "function" ? answer(args) : answer;
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    fetch: async () => ({ ok: true }),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => io.lines.push(line),
    readVariables: () => io.variables,
    writeVariables: (text) => {
      io.variables = text;
    },
  };
  return io;
}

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
  assert.equal(io.variables, `image_tag = "${NEW}"\nallowed_cidr = "203.0.113.10/32"\n`);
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

test("the first push names no rollback tag", async () => {
  const io = fakeIo();
  io.images.clear();
  await push(io);
  assert.match(output(io), /no proven earlier version/);
});

test("push does not call a released version proven when no healthy task runs it", async () => {
  const io = fakeIo({ "ecs list-tasks": { taskArns: [] } });
  await push(io);
  assert.doesNotMatch(output(io), /To roll back/);
  assert.match(output(io), new RegExp(`${OLD}, but no healthy task`));
});

test("a push during an unfinished deployment names no rollback tag and still uploads", async () => {
  const io = fakeIo({ "ecs describe-services": { services: [service(deployment("api:2", "IN_PROGRESS"))] } });
  await push(io);
  assert.match(output(io), /no proven earlier version/);
  assert.equal(ran(io, "docker", "push").length, 1);
});

test("the image tag is added when the variable file has none", () => {
  assert.equal(withImageTag('allowed_cidr = "x"', NEW), `allowed_cidr = "x"\nimage_tag = "${NEW}"\n`);
});

test("on prints the address of the healthy task", async () => {
  const io = fakeIo();
  await turnOn(io);
  assert.ok(ran(io, "aws", "update-service")[0].args.includes("1"));
  assert.match(output(io), /http:\/\/203\.0\.113\.20:4000\/health/);
});

test("on fails when no task becomes healthy", async () => {
  const io = fakeIo({ "ecs describe-tasks": { tasks: [task({ healthStatus: "UNHEALTHY" })] } });
  await assert.rejects(turnOn(io), /did not become healthy.*made-up event/);
});

test("on stops before starting anything when the image was never uploaded", async () => {
  const io = fakeIo();
  io.images.clear();
  await assert.rejects(turnOn(io), /not uploaded.*api:push/);
  assert.equal(ran(io, "aws", "update-service").length, 0);
});

test("on says why the last task stopped", async () => {
  const stopped = [
    task({ lastStatus: "STOPPED", stoppedAt: "2026-01-01T10:00:00Z", stoppedReason: "older reason" }),
    task({ lastStatus: "STOPPED", stoppedAt: "2026-01-01T10:05:00Z", stoppedReason: "newest reason" }),
  ];
  const io = fakeIo({ "ecs describe-tasks": { tasks: stopped } });
  await assert.rejects(turnOn(io), /newest reason/);
});

test("on ignores a healthy task of another version", async () => {
  const io = fakeIo({ "ecs describe-tasks": { tasks: [task({ taskDefinitionArn: "api:1" })] } });
  await assert.rejects(turnOn(io), /did not become healthy/);
});

test("on fails without starting anything when ECS has already gone back to an earlier version", async () => {
  const io = fakeIo({ "ecs describe-services": { services: [service(deployment("api:1", "COMPLETED"))] } });
  await assert.rejects(turnOn(io), /not using the version/);
  assert.equal(ran(io, "aws", "update-service").length, 0);
});

test("on fails when ECS goes back to an earlier version while it waits", async () => {
  const states = [deployment("api:2", "IN_PROGRESS"), deployment("api:2", "IN_PROGRESS"), deployment("api:1", "COMPLETED")];
  const io = fakeIo({ "ecs describe-services": () => ({ services: [service(states.shift())] }) });
  await assert.rejects(turnOn(io), /not using the version/);
});

test("on points at allowed_cidr when a healthy task does not answer", async () => {
  const io = fakeIo();
  io.fetch = async () => {
    throw new Error("timeout");
  };
  await assert.rejects(turnOn(io), /allowed_cidr/);
});

test("off waits for a task that has left the running list but is still stopping", async () => {
  const states = ["DEPROVISIONING", "DEPROVISIONING", "STOPPED"];
  let listed = false;
  const io = fakeIo({
    "ecs list-tasks": () => {
      const taskArns = listed ? [] : ["task-1"];
      listed = true;
      return { taskArns };
    },
    "ecs describe-services": { services: [service({ desiredCount: 0, runningCount: 0 })] },
    "ecs describe-tasks": () => ({ tasks: [task({ lastStatus: states.shift() })] }),
  });
  await turnOff(io);
  assert.equal(states.length, 0);
  assert.ok(ran(io, "aws", "update-service")[0].args.includes("0"));
  assert.match(output(io), /API is off/);
});

test("off waits for a task that was still starting", async () => {
  const pending = [1, 0];
  const io = fakeIo({
    "ecs list-tasks": { taskArns: [] },
    "ecs describe-services": () => ({
      services: [service({ desiredCount: 0, runningCount: 0, pendingCount: pending.shift() })],
    }),
  });
  await turnOff(io);
  assert.equal(pending.length, 0);
});

test("off fails when a task does not stop in time", async () => {
  const io = fakeIo();
  await assert.rejects(turnOff(io), /did not stop in time/);
});
