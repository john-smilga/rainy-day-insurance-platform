import assert from "node:assert/strict";
import { test } from "node:test";
import { push, turnOff, turnOn, withImageTag } from "./api.mjs";

const REPO = "registry.example.com/rainy-day-api";
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const VARIABLES = `image_tag    = "${OLD}"\nother     = "kept"\n`;

const ATTACHED = [{ targetGroupArn: "target-group", containerName: "api", containerPort: 4000 }];
const OUTPUTS = {
  repository_url: REPO,
  task_definition_arn: "api:2",
  target_group_arn: "target-group",
  certificate_arn: "certificate",
  zone_id: "ZONE",
  api_host: "api.example.com",
};

const service = (overrides = {}) => ({
  status: "ACTIVE",
  desiredCount: 1,
  runningCount: 1,
  pendingCount: 0,
  loadBalancers: ATTACHED,
  healthCheckGracePeriodSeconds: 30,
  deployments: [{ status: "PRIMARY", taskDefinition: "api:2", rolloutState: "COMPLETED" }],
  events: [{ message: "made-up event" }],
  ...overrides,
});

const deployment = (taskDefinition, rolloutState) => ({
  deployments: [{ status: "PRIMARY", taskDefinition, rolloutState }],
});

const imageOf = (tag) => ({ taskDefinition: { containerDefinitions: [{ image: `${REPO}:${tag}` }] } });

const task = (overrides = {}) => ({
  taskArn: "task-1",
  taskDefinitionArn: "api:2",
  lastStatus: "RUNNING",
  healthStatus: "HEALTHY",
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
    service: service({ desiredCount: 0, runningCount: 0, loadBalancers: [] }),
    inAws: new Set(),
    tracked: new Set(),
    run(program, args, options = {}) {
      io.calls.push({ program, args, options });
      const key = program === "aws" ? args.slice(0, 2).join(" ") : `${program} ${args.find((a) => !a.startsWith("-"))}`;
      const defaults = {
        "git status": "",
        "git rev-parse": NEW,
        "terraform output": OUTPUTS[args.at(-1)],
        "terraform state": () => {
          if (io.tracked.size === 0) throw new Error("terraform failed. No state file was found!");
          return [...io.tracked].join("\n");
        },
        "terraform apply": () => {
          for (const part of ["aws_lb.api", "aws_route53_record.api"]) {
            io.inAws.add(part);
            io.tracked.add(part);
          }
          return "";
        },
        "terraform destroy": () => {
          for (const part of io.tracked) io.inAws.delete(part);
          io.tracked.clear();
          return "";
        },
        "acm describe-certificate": { Certificate: { Status: "ISSUED", NotAfter: "2030-01-01T00:00:00Z" } },
        "elbv2 describe-load-balancers": () => {
          if (!io.inAws.has("aws_lb.api")) throw new Error("aws elbv2 failed. LoadBalancerNotFound");
          return { LoadBalancers: [{ LoadBalancerArn: "load-balancer" }] };
        },
        "route53 list-resource-record-sets": () => ({
          ResourceRecordSets: [
            { Name: "api.example.com.", Type: "A", SetIdentifier: "off" },
            ...(io.inAws.has("aws_route53_record.api")
              ? [{ Name: "api.example.com.", Type: "A", SetIdentifier: "on" }]
              : []),
          ],
        }),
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
        "ecs describe-services": () => ({ services: [io.service] }),
        "ecs describe-task-definition": imageOf(OLD),
        "ecs update-service": () => {
          const count = Number(args[args.indexOf("--desired-count") + 1]);
          const loadBalancers = JSON.parse(args[args.indexOf("--load-balancers") + 1]);
          io.service = service({ desiredCount: count, runningCount: count, loadBalancers });
          return {};
        },
        "ecs list-tasks": () => ({ taskArns: io.service.runningCount > 0 ? ["task-1"] : [] }),
        "ecs describe-tasks": () => ({ tasks: [task(io.service.runningCount > 0 ? {} : { lastStatus: "STOPPED" })] }),
      };
      const answer = key in answers ? answers[key] : defaults[key];
      if (answer === undefined) throw new Error(`unexpected command: ${key}`);
      const value = typeof answer === "function" ? answer(args) : answer;
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    yes: false,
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

/** The calls that change something, in order. */
const changes = (io) =>
  io.calls
    .map((c) => c.args[1])
    .filter((word) => ["apply", "destroy", "update-service"].includes(word));

/** Starts from an API that is on. */
function turnedOn(answers) {
  const io = fakeIo(answers);
  io.service = service();
  for (const part of ["aws_lb.api", "aws_route53_record.api"]) {
    io.inAws.add(part);
    io.tracked.add(part);
  }
  return io;
}

test("push refuses uncommitted changes", async () => {
  const io = fakeIo({ "git status": " M README.md" });
  await assert.rejects(push(io), /uncommitted/);
  assert.equal(ran(io, "docker", "build").length, 0);
});

test("push builds for ARM, uploads, and changes only the image tag", async () => {
  const io = turnedOn();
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
  const io = turnedOn({ "git rev-parse": () => head });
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
  assert.equal(withImageTag('other = "x"', NEW), `other = "x"\nimage_tag = "${NEW}"\n`);
});

test("on creates the load balancer, then starts the API behind it", async () => {
  const io = fakeIo();
  await turnOn(io);
  assert.deepEqual(changes(io), ["apply", "update-service"]);
  assert.deepEqual(ran(io, "aws", "update-service")[0].args.slice(6, 12), [
    "--desired-count",
    "1",
    "--load-balancers",
    JSON.stringify(ATTACHED),
    "--health-check-grace-period-seconds",
    "30",
  ]);
  assert.match(output(io), /The API is on: https:\/\/api\.example\.com\/health/);
});

test("on twice leaves a healthy service alone", async () => {
  const io = turnedOn();
  await turnOn(io);
  assert.deepEqual(changes(io), ["apply"]);
});

test("on repairs a count and a connection that do not match", async () => {
  for (const broken of [{ desiredCount: 0 }, { loadBalancers: [] }, { healthCheckGracePeriodSeconds: 0 }]) {
    const io = turnedOn();
    io.service = service(broken);
    await turnOn(io);
    assert.deepEqual(changes(io), ["apply", "update-service"]);
  }
});

test("Terraform asks on the terminal, and --yes answers for it", async () => {
  const asking = fakeIo();
  await turnOn(asking);
  await turnOff(asking);
  const agreed = fakeIo();
  agreed.yes = true;
  await turnOn(agreed);
  await turnOff(agreed);
  for (const word of ["apply", "destroy"]) {
    const [question] = ran(asking, "terraform", word);
    assert.equal(question.options.interactive, true);
    assert.ok(!question.args.includes("-auto-approve"));
    assert.ok(ran(agreed, "terraform", word)[0].args.includes("-auto-approve"));
  }
});

test("on creates nothing when the version, image or certificate is not right", async () => {
  const certificate = (Status, NotAfter) => ({ "acm describe-certificate": { Certificate: { Status, NotAfter } } });
  const cases = [
    [{ "ecs describe-services": { services: [service(deployment("api:1", "COMPLETED"))] } }, /not using the version/],
    [{ "ecs describe-task-definition": imageOf(NEW) }, /not uploaded.*api:push/],
    [certificate("PENDING_VALIDATION", undefined), /certificate is not valid/],
    [certificate("ISSUED", "1969-01-01T00:00:00Z"), /certificate is not valid/],
  ];
  for (const [answers, message] of cases) {
    const io = fakeIo(answers);
    await assert.rejects(turnOn(io), message);
    assert.deepEqual(changes(io), []);
  }
});

test("on fails when no task becomes healthy and says why the last one stopped", async () => {
  const stopped = [
    task({ lastStatus: "STOPPED", stoppedAt: "2026-01-01T10:00:00Z", stoppedReason: "older reason" }),
    task({ lastStatus: "STOPPED", stoppedAt: "2026-01-01T10:05:00Z", stoppedReason: "newest reason" }),
  ];
  const io = fakeIo({ "ecs describe-tasks": { tasks: stopped } });
  await assert.rejects(turnOn(io), /did not become healthy.*made-up event newest reason[\s\S]*api:off/);
});

test("on ignores a healthy task of another version", async () => {
  const io = fakeIo({ "ecs describe-tasks": { tasks: [task({ taskDefinitionArn: "api:1" })] } });
  await assert.rejects(turnOn(io), /did not become healthy/);
});

test("on fails when ECS goes back while it waits, also with the same version", async () => {
  const cases = [
    [deployment("api:1", "COMPLETED"), /not using the version/],
    [{ loadBalancers: [] }, /undid the connection/],
    [deployment("api:2", "FAILED"), /release failed/],
  ];
  for (const [later, message] of cases) {
    const states = [service(), service(), service(deployment("api:2", "IN_PROGRESS")), service(later)];
    const io = fakeIo({ "ecs describe-services": () => ({ services: [states.shift()] }) });
    await assert.rejects(turnOn(io), message);
  }
});

test("on waits for an address that answers late", async () => {
  const io = fakeIo();
  let attempts = 0;
  io.fetch = async () => {
    attempts += 1;
    if (attempts < 4) throw new Error("not found");
    return { ok: true };
  };
  await turnOn(io);
  assert.equal(attempts, 4);
});

test("on gives up on an address that never answers after five minutes", async () => {
  const io = fakeIo();
  io.fetch = async () => ({ ok: false });
  await assert.rejects(turnOn(io), /does not answer[\s\S]*api:off/);
  assert.equal(io.now(), 5 * 60_000);
});

test("on and off can be run again after any step failed", async () => {
  for (const command of [turnOn, turnOff]) {
    for (const step of ["terraform apply", "terraform destroy", "ecs update-service"]) {
      let failed = false;
      const answers = {};
      const io = command === turnOn ? fakeIo(answers) : turnedOn(answers);
      answers[step] = () => {
        failed = true;
        throw new Error("made-up failure");
      };
      const used = await command(io).then(() => false, () => true);
      assert.equal(used, failed);
      delete answers[step];
      await command(io);
      assert.equal(io.inAws.size, command === turnOn ? 2 : 0);
      assert.equal(io.service.desiredCount, command === turnOn ? 1 : 0);
    }
  }
});

test("on and off name what Terraform lost track of", async () => {
  const cases = [
    ["aws_lb.api", /import aws_lb\.api load-balancer/],
    ["aws_route53_record.api", /import aws_route53_record\.api ZONE_api\.example\.com_A_on/],
  ];
  for (const [part, message] of cases) {
    for (const command of [turnOn, turnOff]) {
      const io = fakeIo();
      io.inAws.add(part);
      await assert.rejects(command(io), message);
      assert.deepEqual(changes(io), []);
    }
  }
});

test("a failed lookup is not taken for a missing load balancer", async () => {
  for (const reason of ["AccessDenied", "Could not connect to the endpoint"]) {
    const answers = {
      "elbv2 describe-load-balancers": () => {
        throw new Error(reason);
      },
    };
    await assert.rejects(turnOn(fakeIo(answers)), new RegExp(reason));
    await assert.rejects(turnOff(turnedOn(answers)), new RegExp(reason));
  }
});

test("off stops the API, then deletes the load balancer", async () => {
  const io = turnedOn();
  await turnOff(io);
  assert.deepEqual(changes(io), ["update-service", "destroy"]);
  assert.deepEqual(ran(io, "aws", "update-service")[0].args.slice(6, 10), ["--desired-count", "0", "--load-balancers", "[]"]);
  assert.equal(io.inAws.size, 0);
  assert.match(output(io), /load balancer is gone/);
});

test("off twice creates nothing and leaves the service alone", async () => {
  const io = fakeIo();
  await turnOff(io);
  assert.deepEqual(changes(io), ["destroy"]);
});

test("off does not care about the version, the image or the certificate", async () => {
  const io = turnedOn();
  io.service = service(deployment("api:1", "IN_PROGRESS"));
  io.images.clear();
  await turnOff(io);
  assert.equal(io.inAws.size, 0);
  assert.equal(ran(io, "aws", "describe-certificate").length, 0);
});

test("off waits for a task that has left the running list but is still stopping", async () => {
  const states = ["DEPROVISIONING", "DEPROVISIONING", "STOPPED"];
  let listed = false;
  const io = turnedOn({
    "ecs list-tasks": () => {
      const taskArns = listed ? [] : ["task-1"];
      listed = true;
      return { taskArns };
    },
    "ecs describe-tasks": () => ({ tasks: [task({ lastStatus: states.shift() })] }),
  });
  await turnOff(io);
  assert.equal(states.length, 0);
});

test("off waits for a starting task and for a slow disconnection", async () => {
  const off = { desiredCount: 0, runningCount: 0, loadBalancers: [] };
  const states = [
    service(),
    service({ ...off, pendingCount: 1 }),
    service({ ...off, loadBalancers: ATTACHED }),
    service({ ...off, ...deployment("api:2", "IN_PROGRESS") }),
    service(off),
  ];
  const io = turnedOn({
    "ecs list-tasks": { taskArns: [] },
    "ecs describe-services": () => ({ services: [states.shift()] }),
  });
  await turnOff(io);
  assert.equal(states.length, 0);
});

test("off keeps the load balancer when a task does not stop in time", async () => {
  const io = turnedOn({ "ecs describe-tasks": { tasks: [task()] }, "ecs list-tasks": { taskArns: ["task-1"] } });
  await assert.rejects(turnOff(io), /did not stop in time/);
  assert.deepEqual(changes(io), ["update-service"]);
});

test("off never reports success while the load balancer is still there", async () => {
  const io = turnedOn({ "terraform destroy": "" });
  await assert.rejects(turnOff(io), /still there/);
  assert.doesNotMatch(output(io), /gone/);
});
