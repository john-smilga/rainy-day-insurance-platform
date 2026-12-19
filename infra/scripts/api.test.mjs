import assert from "node:assert/strict";
import { test } from "node:test";
import { release, versionFrom } from "./api.mjs";

const REPO = "registry.example.com/rainy-day-api";
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const ARN = "arn:aws:ecs:us-east-1:000000000000:task-definition";
const TAGS = [{ key: "Project", value: "rainy-day-insurance-platform" }];

const template = (changes = {}) => ({
  taskDefinitionArn: `${ARN}/rainy-day-api-template:3`,
  family: "rainy-day-api-template",
  revision: 3,
  status: "ACTIVE",
  requiresAttributes: [{ name: "made-up" }],
  compatibilities: ["EC2", "FARGATE"],
  registeredAt: "2026-01-01",
  registeredBy: "someone",
  executionRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-execution",
  requiresCompatibilities: ["FARGATE"],
  cpu: "256",
  memory: "512",
  containerDefinitions: [{ name: "api", image: `${REPO}:set-by-release`, environment: [{ name: "PORT", value: "4000" }] }],
  ...changes,
});

const container = (revision, tag, healthStatus = "HEALTHY") => ({
  taskArn: `task-${revision}`,
  taskDefinitionArn: `${ARN}/rainy-day-api:${revision}`,
  lastStatus: "RUNNING",
  healthStatus,
  containers: [{ name: "api", image: `${REPO}:${tag}`, healthStatus }],
});

const deployment = (revision, rolloutState = "COMPLETED", status = "PRIMARY") => ({
  id: `deployment-${revision}`,
  status,
  taskDefinition: `${ARN}/rainy-day-api:${revision}`,
  rolloutState,
});

/** A made-up AWS with version 5 running the old image, and fake programs around it. */
function fakeIo(answers = {}) {
  const io = {
    calls: [],
    lines: [],
    clock: 0,
    onGitHub: false,
    images: new Set([OLD]),
    tags: TAGS,
    template: template(),
    versions: { 5: { ...versionFrom({ ...template(), tags: TAGS }, `${REPO}:${OLD}`), revision: 5, status: "ACTIVE" } },
    service: { status: "ACTIVE", taskDefinition: `${ARN}/rainy-day-api:5`, deployments: [deployment(5)] },
    tasks: [container(5, OLD)],
    /** What ECS does after an update. By default the new version takes over at once. */
    onUpdate(revision) {
      io.service = { ...io.service, taskDefinition: `${ARN}/rainy-day-api:${revision}`, deployments: [deployment(revision)] };
      io.tasks = [container(revision, NEW)];
    },
    run(program, args, options = {}) {
      io.calls.push({ program, args, options });
      const key = program === "aws" ? args.slice(0, 2).join(" ") : `${program} ${args[0]}`;
      const after = (flag) => args[args.indexOf(flag) + 1];
      const defaults = {
        "git status": () => "",
        "git rev-parse": () => NEW,
        "docker build": () => "",
        "docker login": () => "",
        "docker push": () => {
          io.images.add(args.at(-1).split(":").at(-1));
          return "";
        },
        "ecr get-login-password": () => "made-up-password",
        "ecr describe-repositories": () => ({ repositories: [{ repositoryUri: REPO }] }),
        "ecr describe-images": () => {
          if (!io.images.has(after("--image-ids").slice("imageTag=".length))) throw new Error("ImageNotFoundException");
          return {};
        },
        "ecs describe-services": () => (io.service ? { services: [io.service] } : { failures: [{ reason: "MISSING" }] }),
        "ecs describe-task-definition": () => {
          const name = after("--task-definition");
          // AWS gives the tags only when asked.
          const tags = args.includes("TAGS") ? { tags: io.tags } : {};
          return { taskDefinition: name === io.template.family ? io.template : io.versions[name.split(":").at(-1)], ...tags };
        },
        "ecs register-task-definition": () => {
          const revision = Math.max(...Object.keys(io.versions).map(Number)) + 1;
          io.versions[revision] = JSON.parse(after("--cli-input-json"));
          return { taskDefinition: { taskDefinitionArn: `${ARN}/rainy-day-api:${revision}` } };
        },
        "ecs update-service": () => {
          const revision = after("--task-definition").split(":").at(-1);
          io.onUpdate(revision);
          return { service: { deployments: [deployment(revision, "IN_PROGRESS")] } };
        },
        "ecs list-tasks": () => ({ taskArns: io.tasks.map((task) => task.taskArn) }),
        "ecs describe-tasks": () => ({ tasks: io.tasks }),
      };
      const answer = answers[key] ?? defaults[key];
      if (!answer) throw new Error(`unexpected command: ${key}`);
      const value = answer(args);
      return typeof value === "string" ? value : JSON.stringify(value);
    },
    fetch: async () => new Response(JSON.stringify({ status: "ok", service: "api" })),
    now: () => io.clock,
    sleep: async (ms) => {
      io.clock += ms;
    },
    log: (line) => io.lines.push(line),
  };
  return io;
}

const fails = (message) => () => {
  throw new Error(message);
};
const ran = (io, program, word) => io.calls.filter((call) => call.program === program && call.args.includes(word));
const output = (io) => io.lines.join("\n");
const changedNothing = (io) => {
  assert.equal(ran(io, "docker", "push").length, 0);
  assert.equal(ran(io, "aws", "register-task-definition").length, 0);
  assert.equal(ran(io, "aws", "update-service").length, 0);
};

test("a release uploads, registers, updates and checks, in this order", async () => {
  const io = fakeIo();
  const addresses = [];
  const answer = io.fetch;
  io.fetch = (url, options) => {
    addresses.push(url);
    assert.equal(options.redirect, "error");
    return answer();
  };
  await release(io);
  const steps = io.calls.map((call) => call.args.find((word) => ["push", "register-task-definition", "update-service", "list-tasks"].includes(word)));
  assert.deepEqual(steps.filter(Boolean), ["push", "register-task-definition", "update-service", "list-tasks"]);
  assert.ok(ran(io, "docker", "build")[0].args.includes("linux/arm64"));
  assert.deepEqual(addresses, ["https://rainydayplatform.com/health", "https://api.rainydayplatform.com/health"]);
  assert.match(output(io), new RegExp(`live: rainy-day-api:6 with image ${NEW}`));
});

test("a version is the template with another family and image, without what AWS added", async () => {
  const io = fakeIo();
  await release(io);
  assert.deepEqual(io.versions[6], {
    family: "rainy-day-api",
    executionRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-execution",
    requiresCompatibilities: ["FARGATE"],
    cpu: "256",
    memory: "512",
    containerDefinitions: [{ name: "api", image: `${REPO}:${NEW}`, environment: [{ name: "PORT", value: "4000" }] }],
    tags: TAGS,
  });
});

test("the update names only the version, so nothing else about the service can change", async () => {
  const io = fakeIo();
  await release(io);
  const flags = ran(io, "aws", "update-service")[0].args.filter((word) => word.startsWith("--"));
  assert.deepEqual(flags, ["--cluster", "--service", "--task-definition", "--region", "--output", "--no-cli-pager"]);
});

test("the registry password goes over standard input only", async () => {
  const io = fakeIo();
  await release(io);
  assert.equal(ran(io, "docker", "login")[0].options.input, "made-up-password");
  assert.ok(io.calls.every((call) => !call.args.includes("made-up-password")));
  assert.doesNotMatch(output(io), /made-up-password/);
});

test("refuses uncommitted changes", async () => {
  const io = fakeIo({ "git status": () => " M README.md" });
  await assert.rejects(release(io), /uncommitted/);
  changedNothing(io);
});

test("an image that exists is not built again", async () => {
  const io = fakeIo();
  io.images.add(NEW);
  await release(io);
  assert.equal(ran(io, "docker", "build").length, 0);
  assert.match(output(io), /live: rainy-day-api:6/);
});

test("a version that already runs is only checked", async () => {
  const io = fakeIo({ "git rev-parse": () => OLD });
  await release(io);
  changedNothing(io);
  assert.match(output(io), /rainy-day-api:5 with image aaaaaaaaaaaa already runs/);
});

test("the same image is released again when the template changed", async () => {
  const io = fakeIo({ "git rev-parse": () => OLD });
  io.template = template({ memory: "1024" });
  io.onUpdate = (revision) => {
    io.service = { ...io.service, deployments: [deployment(revision)] };
    io.tasks = [container(revision, OLD)];
  };
  await release(io);
  assert.equal(io.versions[6].memory, "1024");
  assert.match(output(io), /live: rainy-day-api:6/);
});

for (const [name, change] of [
  ["its tags", (io) => (io.tags = [])],
  ["its tags", (io) => (io.tags = [...TAGS, { key: "Extra", value: "made-up" }])],
  ["its execution role", (io) => (io.template = template({ executionRoleArn: "arn:aws:iam::000000000000:role/other" }))],
  ["a role for the API itself", (io) => (io.template = template({ taskRoleArn: "arn:aws:iam::000000000000:role/other" }))],
  ["its image", (io) => (io.template.containerDefinitions[0].image = "other.example.com/api:set-by-release")],
  ["its container", (io) => (io.template.containerDefinitions[0].name = "other")],
]) {
  test(`stops before the upload when the template is wrong about ${name}`, async () => {
    const io = fakeIo();
    change(io);
    await assert.rejects(release(io), new RegExp(name));
    changedNothing(io);
  });
}

for (const [name, answer] of [
  ["a refused request", fails("AccessDeniedException")],
  ["another failure", () => ({ services: [], failures: [{ reason: "made-up reason" }] })],
  ["an empty answer", () => ({ services: [], failures: [] })],
]) {
  test(`changes nothing after ${name} about the service`, async () => {
    const io = fakeIo({ "ecs describe-services": answer });
    await assert.rejects(release(io));
    changedNothing(io);
    assert.match(output(io), /Running now: rainy-day-api:5|running version is unknown/);
  });
}

test("changes nothing when AWS refuses to say whether the image exists", async () => {
  const io = fakeIo({ "ecr describe-images": fails("AccessDeniedException") });
  await assert.rejects(release(io), /AccessDenied/);
  changedNothing(io);
});

test("changes nothing when AWS does not say which version the service runs", async () => {
  const io = fakeIo();
  io.service.deployments = [];
  await assert.rejects(release(io), /did not say which version/);
  changedNothing(io);
  assert.equal(ran(io, "docker", "build").length, 0);
});

test("changes nothing while another deployment runs", async () => {
  const io = fakeIo();
  io.service.deployments = [deployment(6, "IN_PROGRESS"), deployment(5, "COMPLETED", "ACTIVE")];
  await assert.rejects(release(io), /in progress/);
  changedNothing(io);
});

test("registers nothing when someone else released during the build", async () => {
  const io = fakeIo({
    "docker build": () => {
      io.onUpdate(9);
      return "";
    },
  });
  await assert.rejects(release(io), /someone else released/);
  assert.match(output(io), /Running now: rainy-day-api:9/);
  assert.equal(ran(io, "aws", "register-task-definition").length, 0);
});

test("a failed upload registers nothing", async () => {
  const io = fakeIo({ "docker push": fails("docker push failed") });
  await assert.rejects(release(io), /docker push failed/);
  assert.match(output(io), /Running now: rainy-day-api:5 \(image a+, healthy\)/);
  assert.equal(ran(io, "aws", "register-task-definition").length, 0);
});

test("a refused update says that the old version runs", async () => {
  const io = fakeIo({ "ecs update-service": fails("AccessDeniedException") });
  await assert.rejects(release(io), /AccessDenied/);
  assert.match(output(io), /Running now: rainy-day-api:5 \(image aaaaaaaaaaaa, healthy\)/);
});

for (const [name, deployments] of [
  ["ECS went back", [deployment(5)]],
  ["ECS marks it as failed", [deployment(6, "FAILED"), deployment(5, "COMPLETED", "ACTIVE")]],
]) {
  test(`a deployment fails the release when ${name}`, async () => {
    const io = fakeIo();
    io.onUpdate = () => {
      io.service = { ...io.service, deployments };
    };
    await assert.rejects(release(io), /deployment of rainy-day-api:6 failed/);
    assert.match(output(io), /Running now: rainy-day-api:5/);
  });
}

test("a deployment that ECS does not show at once is waited for", async () => {
  const io = fakeIo();
  const old = io.service;
  const update = io.onUpdate;
  io.onUpdate = (revision) => {
    update(revision);
    const fresh = io.service;
    io.service = old;
    const sleep = io.sleep;
    io.sleep = async (ms) => {
      await sleep(ms);
      io.service = fresh;
    };
  };
  await release(io);
  assert.match(output(io), /live: rainy-day-api:6/);
});

test("a container that ends while it is looked up is asked about again", async () => {
  let asked = 0;
  const io = fakeIo({
    "ecs describe-tasks": () => {
      asked += 1;
      return asked === 1 ? { tasks: [], failures: [{ reason: "MISSING" }] } : { tasks: io.tasks };
    },
  });
  await release(io);
  assert.match(output(io), /live: rainy-day-api:6/);
});

test("an incomplete answer about the containers never counts as nothing running", async () => {
  const missing = () => ({ tasks: [], failures: [{ reason: "MISSING" }] });
  const io = fakeIo({ "docker push": fails("docker push failed"), "ecs describe-tasks": missing });
  await assert.rejects(release(io), /docker push failed/);
  assert.match(output(io), /running version is unknown/);

  const setup = fakeIo({ "ecs describe-tasks": missing });
  setup.service.deployments = [deployment(5, "FAILED")];
  await assert.rejects(release(setup, { firstSetup: true }), /incomplete answer/);
  changedNothing(setup);
});

test("after a failed release the next one compares with the version that runs", async () => {
  const io = fakeIo({ "git rev-parse": () => OLD });
  io.versions[6] = { ...io.versions[5], memory: "1" };
  await release(io);
  changedNothing(io);
  assert.match(output(io), /live: rainy-day-api:5/);
});

test("a deployment that never ends says what runs and that ECS may go on", async () => {
  const io = fakeIo();
  io.onUpdate = () => {
    io.service = { ...io.service, deployments: [deployment(6, "IN_PROGRESS"), deployment(5, "COMPLETED", "ACTIVE")] };
    io.tasks = [container(5, OLD), container(6, NEW, "UNKNOWN")];
  };
  await assert.rejects(release(io), /took too long/);
  assert.match(output(io), /rainy-day-api:5 \(image a+, healthy\), rainy-day-api:6 \(image b+, not healthy\)/);
  assert.match(output(io), /Newest deployment: rainy-day-api:6, IN_PROGRESS/);
});

for (const [name, task] of [
  ["is not healthy", container(6, NEW, "UNHEALTHY")],
  ["runs another image", container(6, OLD)],
]) {
  test(`fails when the new container ${name}`, async () => {
    const io = fakeIo();
    const update = io.onUpdate;
    io.onUpdate = (revision) => {
      update(revision);
      io.tasks = [task];
    };
    await assert.rejects(release(io), /No healthy container runs rainy-day-api:6/);
  });
}

for (const [name, response] of [
  ["an error status", () => new Response(JSON.stringify({ status: "ok", service: "api" }), { status: 503 })],
  ["another page", () => new Response("<html></html>")],
  ["another service", () => new Response(JSON.stringify({ status: "ok", service: "web" }))],
]) {
  test(`a public address with ${name} fails the release and shows the new version live`, async () => {
    const io = fakeIo();
    io.fetch = async () => response();
    await assert.rejects(release(io), /gives no healthy answer/);
    assert.match(output(io), /Running now: rainy-day-api:6 \(image b+, healthy\)/);
  });
}

test("says that the running version is unknown when AWS cannot be read after a failure", async () => {
  const io = fakeIo({ "ecs update-service": fails("made-up failure"), "ecs list-tasks": fails("no connection") });
  await assert.rejects(release(io), /made-up failure/);
  assert.match(output(io), /running version is unknown/);
});

test("an ordinary release needs a service", async () => {
  const io = fakeIo();
  io.service = undefined;
  await assert.rejects(release(io), /no service/);
  changedNothing(io);
});

for (const [name, answer] of [
  ["cluster", fails("ClusterNotFoundException")],
  ["service", () => ({ services: [], failures: [{ reason: "MISSING" }] })],
  ["service that was deleted", () => ({ services: [{ status: "INACTIVE" }] })],
]) {
  test(`the first setup works without a ${name} and names the version for Terraform`, async () => {
    const io = fakeIo({ "ecs describe-services": answer });
    await assert.rejects(release(io, { firstSetup: true }), /--empty-account/);
    changedNothing(io);
    await release(io, { firstSetup: true, emptyAccount: true });
    assert.equal(ran(io, "docker", "push").length, 1);
    assert.equal(ran(io, "aws", "update-service").length, 0);
    assert.match(output(io), /-var api_task_definition=rainy-day-api:6/);
  });
}

test("the first setup can prepare a fix after the first deployment failed", async () => {
  const io = fakeIo();
  io.service.deployments = [deployment(5, "FAILED")];
  io.tasks = [];
  await release(io, { firstSetup: true });
  assert.equal(ran(io, "aws", "update-service").length, 0);
  assert.match(output(io), /Registered rainy-day-api:6/);
});

test("the first setup is refused when AWS does not show a failed deployment", async () => {
  for (const deployments of [undefined, []]) {
    const io = fakeIo();
    io.service.deployments = deployments;
    io.tasks = [];
    await assert.rejects(release(io, { firstSetup: true }), /does not show that the first deployment failed/);
    changedNothing(io);
  }
});

test("the first setup is refused for a service that works, one that deploys, and on GitHub", async () => {
  const working = fakeIo();
  await assert.rejects(release(working, { firstSetup: true }), /ordinary release/);
  changedNothing(working);

  const deploying = fakeIo();
  deploying.service.deployments = [deployment(5, "IN_PROGRESS")];
  await assert.rejects(release(deploying, { firstSetup: true }), /ordinary release/);
  changedNothing(deploying);

  const github = fakeIo();
  github.onGitHub = true;
  github.service = undefined;
  await assert.rejects(release(github, { firstSetup: true, emptyAccount: true }), /person's computer/);
  changedNothing(github);
});
