import assert from "node:assert/strict";
import { test } from "node:test";
import { release as releaseTo, rollback, versionFrom as versionOf } from "./api.mjs";

const REPO = "registry.example.com/rainy-day-api";
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const ARN = "arn:aws:ecs:us-east-1:000000000000:task-definition";
const TAGS = [{ key: "Project", value: "rainy-day-insurance-platform" }];

/** The full id of a made-up commit. */
const full = (short) => short.padEnd(40, "0");
/** Git with this commit checked out on main. */
const on = (short) => (args) => (args.includes("--abbrev-ref") ? "main" : full(short));

const SERVICES = { production: "rainy-day-api", staging: "rainy-day-api-staging" };
const versionFrom = (definition, image, family = SERVICES.production) => versionOf(definition, image, family);

/** A release the way a person starts it on a computer, or GitHub when the test says so. */
const release = (io, options = {}) =>
  releaseTo(io, io.environment, {
    withoutStaging: io.environment === "production" && !io.onGitHub && !options.firstSetup,
    ...options,
  });

const ENVIRONMENT = [
  { name: "PORT", value: "4000" },
  { name: "DATABASE_HOST", value: "database.example.com" },
  { name: "DATABASE_SECRET_ARN", value: "made-up-secret-arn" },
];

const template = (changes = {}, service = SERVICES.production) => ({
  taskDefinitionArn: `${ARN}/${service}-template:3`,
  family: `${service}-template`,
  revision: 3,
  status: "ACTIVE",
  requiresAttributes: [{ name: "made-up" }],
  compatibilities: ["EC2", "FARGATE"],
  registeredAt: "2026-01-01",
  registeredBy: "someone",
  executionRoleArn: `arn:aws:iam::000000000000:role/${service}-execution`,
  taskRoleArn: `arn:aws:iam::000000000000:role/${service}-task`,
  requiresCompatibilities: ["FARGATE"],
  cpu: "256",
  memory: "512",
  containerDefinitions: [{ name: "api", image: `${REPO}:set-by-release`, environment: ENVIRONMENT }],
  ...changes,
});

const container = (revision, tag, healthStatus = "HEALTHY", service = SERVICES.production) => ({
  taskArn: `task-${revision}`,
  taskDefinitionArn: `${ARN}/${service}:${revision}`,
  lastStatus: "RUNNING",
  healthStatus,
  containers: [{ name: "api", image: `${REPO}:${tag}`, healthStatus }],
});

const deployment = (revision, rolloutState = "COMPLETED", status = "PRIMARY", id = `deployment-${revision}`, service = SERVICES.production) => ({
  id,
  status,
  taskDefinition: `${ARN}/${service}:${revision}`,
  rolloutState,
});

/** The last word after a flag, up to the next flag. */
const wordsAfter = (args, flag) => {
  const rest = args.slice(args.indexOf(flag) + 1);
  const end = rest.findIndex((word) => word.startsWith("--"));
  return end < 0 ? rest : rest.slice(0, end);
};

/**
 * A made-up AWS with version 5 running the old image, and fake programs around it. Production finds the new image
 * uploaded, because staging did that.
 */
function fakeIo(answers = {}, environment = "production") {
  const service = SERVICES[environment];
  const io = {
    calls: [],
    lines: [],
    clock: 0,
    environment,
    onGitHub: false,
    attempt: "1",
    staging: { commit: full(NEW), attempt: "1", template: "3" },
    handedOver: undefined,
    handOver: (values) => {
      io.handedOver = values;
    },
    images: new Set(environment === "production" ? [OLD, NEW] : [OLD]),
    tags: TAGS,
    template: template({}, service),
    versions: { 5: { ...versionFrom({ ...template({}, service), tags: TAGS }, `${REPO}:${OLD}`, service), revision: 5, status: "ACTIVE" } },
    service: { status: "ACTIVE", taskDefinition: `${ARN}/${service}:5`, networkConfiguration: { awsvpcConfiguration: {} }, deployments: [deployment(5, "COMPLETED", "PRIMARY", "deployment-5", service)] },
    tasks: [container(5, OLD, "HEALTHY", service)],
    /** Every successful deployment, oldest first, with the number of containers that ran when it finished. */
    history: [{ number: 5, containers: 1 }],
    pageSize: 100,
    /** What ECS does after an update. By default the new version takes over at once. */
    onUpdate(revision) {
      // Every deployment has its own id, also when a version comes back.
      const primary = deployment(revision, "COMPLETED", "PRIMARY", `deployment-${revision}-${io.history.length}`, service);
      io.latest = primary;
      io.service = { ...io.service, taskDefinition: primary.taskDefinition, deployments: [primary] };
      const image = io.versions[revision]?.containerDefinitions[0].image ?? NEW;
      io.tasks = [container(revision, image.split(":").at(-1), "HEALTHY", service)];
      io.history.push({ number: Number(revision), containers: 1 });
    },
    run(program, args, options = {}) {
      io.calls.push({ program, args, options });
      const key = program === "aws" ? args.slice(0, 2).join(" ") : `${program} ${args[0]}`;
      const after = (flag) => args[args.indexOf(flag) + 1];
      const defaults = {
        "git status": () => "",
        "git rev-parse": on(NEW),
        "git ls-remote": () => `${io.run("git", ["rev-parse", "HEAD"])}\trefs/heads/main`,
        "git merge-base": () => "",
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
          return { imageDetails: [{ imageTags: ["other", after("--image-ids").slice("imageTag=".length)] }] };
        },
        "ecs describe-services": () => (io.service ? { services: [io.service] } : { failures: [{ reason: "MISSING" }] }),
        "ecs describe-task-definition": () => {
          const name = after("--task-definition");
          // AWS gives the tags only when asked.
          const tags = args.includes("TAGS") ? { tags: io.tags } : {};
          // Staging asks for the number of production's template too.
          if (name === "rainy-day-api-template" && environment === "staging") return { taskDefinition: template(), ...tags };
          if (name === io.template.family) return { taskDefinition: io.template, ...tags };
          const version = io.versions[name.split(":").at(-1)];
          if (!version) {
            throw new Error("An error occurred (ClientException) when calling it: Unable to describe task definition.");
          }
          return { taskDefinition: { status: "ACTIVE", ...version }, ...tags };
        },
        "ecs register-task-definition": () => {
          const revision = Math.max(...Object.keys(io.versions).map(Number)) + 1;
          io.versions[revision] = JSON.parse(after("--cli-input-json"));
          return { taskDefinition: { taskDefinitionArn: `${ARN}/${service}:${revision}` } };
        },
        "ecs update-service": () => {
          const revision = after("--task-definition").split(":").at(-1);
          io.onUpdate(revision);
          // The answer names the new deployment at once, even when the service does not show it yet.
          const id = io.latest?.taskDefinition.endsWith(`:${revision}`) ? io.latest.id : undefined;
          return { service: { deployments: [deployment(revision, "IN_PROGRESS", "PRIMARY", id, service)] } };
        },
        "ecs list-service-deployments": () => {
          assert.equal(after("--status"), "SUCCESSFUL");
          const start = args.includes("--next-token") ? Number(after("--next-token")) : 0;
          const end = start + io.pageSize;
          return {
            serviceDeployments: io.history.slice(start, end).map((_item, index) => ({ serviceDeploymentArn: `d-${start + index}` })),
            ...(end < io.history.length ? { nextToken: String(end) } : {}),
          };
        },
        // Both answers come in another order than the question.
        "ecs describe-service-deployments": () => {
          const arns = wordsAfter(args, "--service-deployment-arns");
          assert.ok(arns.length <= 20);
          return {
            serviceDeployments: arns.reverse().map((arn) => {
              const index = Number(arn.slice(2));
              const { number, containers } = io.history[index];
              return {
                serviceDeploymentArn: arn,
                createdAt: new Date(index * 60_000).toISOString(),
                targetServiceRevision: { arn: `r-${number}`, runningTaskCount: containers },
              };
            }),
          };
        },
        "ecs describe-service-revisions": () => {
          const arns = wordsAfter(args, "--service-revision-arns");
          assert.ok(arns.length <= 20 && new Set(arns).size === arns.length);
          return {
            serviceRevisions: arns
              .reverse()
              .map((arn) => ({ serviceRevisionArn: arn, taskDefinition: `${ARN}/rainy-day-api:${arn.slice(2)}` })),
          };
        },
        "ecs list-tasks": () => ({ taskArns: io.tasks.map((task) => task.taskArn) }),
        "ecs run-task": () => ({ tasks: [{ taskArn: "migration" }] }),
        "ecs describe-tasks": () =>
          after("--tasks") === "migration" ? { tasks: [{ lastStatus: "STOPPED", containers: [{ exitCode: io.migrationExit ?? 0 }] }] } : { tasks: io.tasks },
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
  const io = fakeIo({}, "staging");
  const addresses = [];
  const answer = io.fetch;
  io.fetch = (url, options) => {
    addresses.push(url);
    assert.equal(options.redirect, "error");
    return answer();
  };
  await release(io);
  const steps = io.calls.map((call) => call.args.find((word) => ["push", "register-task-definition", "run-task", "update-service", "list-tasks"].includes(word)));
  assert.deepEqual(steps.filter(Boolean), ["push", "register-task-definition", "run-task", "update-service", "list-tasks"]);
  assert.ok(ran(io, "docker", "build")[0].args.includes("linux/arm64"));
  assert.deepEqual(addresses, ["https://staging.rainydayplatform.com/health", "https://api-staging.rainydayplatform.com/health"]);
  assert.match(output(io), new RegExp(`live on staging: rainy-day-api-staging:6 with image ${NEW}`));
});

test("the migration runs the new version, and the old one stays when it fails", async () => {
  for (const environment of ["staging", "production"]) {
    const io = fakeIo({}, environment);
    io.migrationExit = 1;
    await assert.rejects(release(io), /could not update the tables/);
    const [{ args }] = ran(io, "aws", "run-task");
    assert.equal(args[args.indexOf("--task-definition") + 1], `${ARN}/${SERVICES[environment]}:6`);
    assert.equal(ran(io, "aws", "update-service").length, 0);
  }
});

test("a release that someone overtook during the migration changes nothing more", async () => {
  const io = fakeIo({}, "staging");
  const { run } = io;
  io.run = (program, args, options) => {
    const answer = run(program, args, options);
    if (args.includes("run-task")) io.service = { ...io.service, deployments: [deployment(9)] };
    return answer;
  };
  await assert.rejects(release(io), /service changed meanwhile/);
  assert.equal(ran(io, "aws", "update-service").length, 0);
});

test("a version is the template with another family and image, without what AWS added", async () => {
  const io = fakeIo();
  await release(io);
  assert.deepEqual(io.versions[6], {
    family: "rainy-day-api",
    executionRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-execution",
    taskRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-task",
    requiresCompatibilities: ["FARGATE"],
    cpu: "256",
    memory: "512",
    containerDefinitions: [{ name: "api", image: `${REPO}:${NEW}`, environment: ENVIRONMENT }],
    tags: TAGS,
  });
});

test("the update names only the version, so nothing else about the service can change", async () => {
  for (const environment of ["staging", "production"]) {
    const io = fakeIo({}, environment);
    await release(io);
    const [{ args }, ...others] = ran(io, "aws", "update-service");
    assert.equal(others.length, 0);
    const flags = args.filter((word) => word.startsWith("--"));
    assert.deepEqual(flags, ["--cluster", "--service", "--task-definition", "--region", "--output", "--no-cli-pager"]);
    assert.equal(args[args.indexOf("--service") + 1], SERVICES[environment]);
  }
});

test("the registry password goes over standard input only", async () => {
  const io = fakeIo({}, "staging");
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
  const io = fakeIo({}, "staging");
  io.images.add(NEW);
  await release(io);
  assert.equal(ran(io, "docker", "build").length, 0);
  assert.match(output(io), /live on staging: rainy-day-api-staging:6/);
});

test("a version that already runs is only checked", async () => {
  const io = fakeIo({ "git rev-parse": on(OLD) });
  await release(io);
  changedNothing(io);
  assert.match(output(io), /rainy-day-api:5 with image aaaaaaaaaaaa already runs/);
});

test("the same image is released again when the template changed", async () => {
  const io = fakeIo({ "git rev-parse": on(OLD) });
  io.template = template({ memory: "1024" });
  io.onUpdate = (revision) => {
    io.service = { ...io.service, deployments: [deployment(revision)] };
    io.tasks = [container(revision, OLD)];
  };
  await release(io);
  assert.equal(io.versions[6].memory, "1024");
  assert.match(output(io), /live on production: rainy-day-api:6/);
});

for (const [name, change] of [
  ["its tags", (io) => (io.tags = [])],
  ["its tags", (io) => (io.tags = [...TAGS, { key: "Extra", value: "made-up" }])],
  ["its execution role", (io) => (io.template = template({ executionRoleArn: "arn:aws:iam::000000000000:role/other" }))],
  ["the role of the API itself", (io) => (io.template = template({ taskRoleArn: undefined }))],
  ["the role of the API itself", (io) => (io.template = template({ taskRoleArn: "arn:aws:iam::000000000000:role/other" }))],
  ["the role of the API itself", (io) => (io.template = template({ taskRoleArn: "arn:aws:iam::999999999999:role/rainy-day-api-task" }))],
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
  }, "staging");
  await assert.rejects(release(io), /someone else released/);
  assert.match(output(io), /Running now: rainy-day-api-staging:9/);
  assert.equal(ran(io, "aws", "register-task-definition").length, 0);
});

test("a failed upload registers nothing", async () => {
  const io = fakeIo({ "docker push": fails("docker push failed") }, "staging");
  await assert.rejects(release(io), /docker push failed/);
  assert.match(output(io), /Running now: rainy-day-api-staging:5 \(image a+, healthy\)/);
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
  assert.match(output(io), /live on production: rainy-day-api:6/);
});

test("a container that ends while it is looked up is asked about again", async () => {
  let asked = 0;
  const io = fakeIo({
    "ecs describe-tasks": (args) => {
      if (args.includes("migration")) return { tasks: [{ lastStatus: "STOPPED", containers: [{ exitCode: 0 }] }] };
      asked += 1;
      return asked === 1 ? { tasks: [], failures: [{ reason: "MISSING" }] } : { tasks: io.tasks };
    },
  });
  await release(io);
  assert.match(output(io), /live on production: rainy-day-api:6/);
});

test("an incomplete answer about the containers never counts as nothing running", async () => {
  const missing = () => ({ tasks: [], failures: [{ reason: "MISSING" }] });
  const io = fakeIo({ "docker push": fails("docker push failed"), "ecs describe-tasks": missing }, "staging");
  await assert.rejects(release(io), /docker push failed/);
  assert.match(output(io), /running version is unknown/);

  const setup = fakeIo({ "ecs describe-tasks": missing });
  setup.service.deployments = [deployment(5, "FAILED")];
  await assert.rejects(release(setup, { firstSetup: true }), /incomplete answer/);
  changedNothing(setup);
});

test("after a failed release the next one compares with the version that runs", async () => {
  const io = fakeIo({ "git rev-parse": on(OLD) });
  io.versions[6] = { ...io.versions[5], memory: "1" };
  await release(io);
  changedNothing(io);
  assert.match(output(io), /live on production: rainy-day-api:5/);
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
    io.images.delete(NEW);
    await assert.rejects(release(io, { firstSetup: true }), /--empty-account/);
    changedNothing(io);
    await release(io, { firstSetup: true, emptyAccount: true });
    assert.equal(ran(io, "docker", "push").length, 1);
    assert.equal(ran(io, "aws", "update-service").length, 0);
    assert.match(output(io), /-var 'api_task_definitions=\{ production = "rainy-day-api:6" \}'/);
  });
}

test("the first setup of either environment takes only the newest main, before it registers anything", async () => {
  const branch = { "git rev-parse": (args) => (args.includes("--abbrev-ref") ? "feature/made-up" : full(NEW)) };
  for (const environment of ["production", "staging"]) {
    for (const answers of [branch, { "git ls-remote": () => `${full(OLD)}\trefs/heads/main` }]) {
      const io = fakeIo(answers, environment);
      io.service = undefined;
      await assert.rejects(release(io, { firstSetup: true, emptyAccount: true }), /only main|not the newest main/);
      changedNothing(io);
    }
  }
  const staging = fakeIo({}, "staging");
  staging.service = undefined;
  await release(staging, { firstSetup: true, emptyAccount: true });
  assert.match(output(staging), /staging = "rainy-day-api-staging:6"/);
});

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

const tagFor = (number) => `c0ffee${String(number).padStart(6, "0")}`;

/** An AWS on which these versions were released one after another, each with its own image. */
function withVersions(numbers, answers = {}) {
  const io = fakeIo(answers);
  const add = (number) => {
    io.images.add(tagFor(number));
    io.versions[number] = {
      ...versionFrom({ ...template(), tags: TAGS }, `${REPO}:${tagFor(number)}`),
      revision: number,
      status: "ACTIVE",
    };
  };
  io.versions = {};
  io.history = [];
  for (const number of numbers) {
    add(number);
    io.onUpdate(number);
  }
  return io;
}

/** Releases the next commit, the way a merge or a person does. */
async function releaseNext(io, { byMerge }) {
  io.startedByMerge = byMerge;
  await release(io);
}

const runs = (io) => Number(io.tasks[0].taskDefinitionArn.split(":").at(-1));

test("without versions a rollback shows the choices and changes nothing", async () => {
  const io = withVersions([6, 7, 8]);
  await rollback(io);
  changedNothing(io);
  assert.match(output(io), /Running: rainy-day-api:8 \(image c0ffee000008\)/);
  assert.match(output(io), /worked before it: rainy-day-api:7 \(image c0ffee000007\)/);
  assert.match(output(io), /pnpm api:rollback --from 8 --to 7/);
  assert.match(output(io), /Also there: rainy-day-api:6 \(image c0ffee000006\)/);
  assert.doesNotMatch(output(io), /paused|Write down/);
});

test("a rollback starts exactly the named version, checks it and builds nothing", async () => {
  for (const to of [7, 6]) {
    const io = withVersions([6, 7, 8]);
    await rollback(io, { from: 8, to });
    const updates = ran(io, "aws", "update-service");
    assert.equal(updates.length, 1);
    assert.ok(updates[0].args.includes(`${ARN}/rainy-day-api:${to}`));
    assert.equal(runs(io), to);
    assert.equal(ran(io, "aws", "register-task-definition").length, 0);
    assert.ok(io.calls.every((call) => call.program === "aws"));
    assert.match(output(io), new RegExp(`back on rainy-day-api:${to} with image ${tagFor(to)}.*paused.*release-api.yml`));
  }
});

test("going back twice never returns to a bad version, and the pause holds until a release by hand", async () => {
  const io = withVersions([6, 7, 8]);
  const back = async (from, to) => {
    io.lines = [];
    await rollback(io);
    assert.match(output(io), new RegExp(`--from ${from} --to ${to}`));
    await rollback(io, { from, to });
    await assert.rejects(releaseNext(io, { byMerge: true }), /paused/);
    assert.equal(runs(io), to);
  };
  await back(8, 7);
  await releaseNext(io, { byMerge: false });
  assert.equal(runs(io), 9);
  await back(9, 7);
  await back(7, 6);
  await releaseNext(io, { byMerge: false });
  assert.equal(runs(io), 10);
  io.versions[10].memory = "1";
  await releaseNext(io, { byMerge: true });
  assert.equal(runs(io), 11);
});

test("a paused merge builds and registers nothing", async () => {
  const io = withVersions([7, 8, 7]);
  io.startedByMerge = true;
  await assert.rejects(release(io), /went back to rainy-day-api:7.*by hand/);
  changedNothing(io);
  assert.equal(ran(io, "docker", "build").length, 0);
  assert.match(output(io), /Automatic releases of the API are paused/);
});

test("a release by hand ends the pause even when the same version already runs", async () => {
  const io = withVersions([7, 8, 7], { "git rev-parse": on(tagFor(7)) });
  await releaseNext(io, { byMerge: false });
  assert.equal(runs(io), 9);
});

test("a release by hand that ECS takes back leaves the pause", async () => {
  const io = withVersions([7, 8, 7]);
  io.onUpdate = () => {};
  await assert.rejects(releaseNext(io, { byMerge: false }), /failed/);
  assert.match(output(io), /are paused/);
  await assert.rejects(releaseNext(io, { byMerge: true }), /went back/);
});

test("a release by hand that only fails its public check ends the pause", async () => {
  const io = withVersions([7, 8, 7]);
  io.fetch = async () => new Response("", { status: 503 });
  await assert.rejects(releaseNext(io, { byMerge: false }), /no healthy answer/);
  assert.match(output(io), /Running now: rainy-day-api:9[\s\S]*are not paused/);
});

test("a version that ECS took back, or that never had a container, does not pause anything", async () => {
  const io = withVersions([7]);
  io.history.push({ number: 8, containers: 0 });
  await releaseNext(io, { byMerge: true });
  assert.match(output(io), /The API is live on production/);
});

test("a merge does not release when the newest deployment failed, a person can", async () => {
  const io = withVersions([7, 8, 7]);
  io.service.deployments = [deployment(9, "FAILED"), deployment(7, "COMPLETED", "ACTIVE")];
  await assert.rejects(releaseNext(io, { byMerge: true }), /did not finish/);
  changedNothing(io);
  assert.match(output(io), /unknown whether automatic releases are paused/);
  await releaseNext(io, { byMerge: false });
  assert.match(output(io), /The API is live on production/);
});

test("a service that changes while a release registers is left alone", async () => {
  const io = withVersions([7, 8]);
  const run = io.run;
  io.run = (program, args, options) => {
    const answer = run(program, args, options);
    if (args[1] === "register-task-definition") io.onUpdate(7);
    return answer;
  };
  await assert.rejects(release(io), /was not started/);
  assert.equal(ran(io, "aws", "update-service").length, 0);
});

test("a service that went away and came back during the build is noticed", async () => {
  const io = withVersions([7, 8], {
    "ecr describe-images": () => {
      io.onUpdate(7);
      io.onUpdate(8);
      return { imageDetails: [{ imageTags: [NEW] }] };
    },
  });
  await assert.rejects(release(io), /someone else released/);
  assert.equal(runs(io), 8);
  assert.equal(ran(io, "aws", "register-task-definition").length, 0);
});

test("a version without a container in its history is no choice", async () => {
  const io = withVersions([6, 7, 8]);
  io.history[1].containers = 0;
  await rollback(io);
  assert.match(output(io), /--from 8 --to 6/);
  assert.doesNotMatch(output(io), /rainy-day-api:7/);
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /never worked/);
  changedNothing(io);
});

for (const [name, change] of [
  ["AWS no longer describes it", (io) => delete io.versions[7]],
  ["it was switched off", (io) => (io.versions[7].status = "INACTIVE")],
  ["its image is gone", (io) => io.images.delete(tagFor(7))],
  ["its image is from elsewhere", (io) => (io.versions[7].containerDefinitions[0].image = `other.example.com/api:${tagFor(7)}`)],
  ["its image is no commit", (io) => (io.versions[7].containerDefinitions[0].image = `${REPO}:made-up-private`)],
  ["its image has the tag unknown", (io) => {
    io.versions[7].containerDefinitions[0].image = `${REPO}:unknown`;
    io.images.add("unknown");
  }],
  ["its container is another one", (io) => (io.versions[7].containerDefinitions[0].name = "other")],
  ["its family is another one", (io) => (io.versions[7].family = "other")],
]) {
  test(`a version is marked and skipped when ${name}`, async () => {
    const io = withVersions([6, 7, 8]);
    change(io);
    await rollback(io);
    assert.match(output(io), /--from 8 --to 6/);
    assert.match(output(io), /Also there: rainy-day-api:7 .*cannot be used/);
    assert.doesNotMatch(output(io), /made-up-private|other\.example/);
    await assert.rejects(rollback(io, { from: 8, to: 7 }), /no longer there/);
    changedNothing(io);
  });
}

test("an unusable highest version still pauses releases", async () => {
  const io = withVersions([7, 8, 7]);
  delete io.versions[8];
  io.startedByMerge = true;
  await assert.rejects(release(io), /paused/);
});

test("an image without the asked tag in the answer does not count", async () => {
  for (const answer of [{}, { imageDetails: [] }, { imageDetails: [{ imageTags: ["other"] }] }]) {
    const io = withVersions([7, 8], { "ecr describe-images": () => answer });
    await assert.rejects(rollback(io, { from: 8, to: 7 }), /no longer there/);
    changedNothing(io);
  }
});

test("refuses the running version, the highest one, an unknown one and a wrong start", async () => {
  const io = withVersions([6, 7, 8, 7]);
  for (const to of [7, 8, 5]) await assert.rejects(rollback(io, { from: 7, to }), /not a version to go back to/);
  await assert.rejects(rollback(io, { from: 8, to: 6 }), /8 does not run any more, rainy-day-api:7 does/);
  changedNothing(io);
});

test("one version without the other changes nothing", async () => {
  for (const versions of [{ to: 7 }, { from: 8 }]) {
    const io = withVersions([7, 8]);
    await assert.rejects(rollback(io, versions), /Name both versions/);
    changedNothing(io);
  }
});

test("a release that finished after the choices were shown stops the rollback", async () => {
  const io = withVersions([7, 8]);
  await rollback(io);
  await releaseNext(io, { byMerge: true });
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /8 does not run any more/);
  assert.equal(runs(io), 9);
});

test("never goes back to a version that would leave automatic releases on", async () => {
  const io = withVersions([6, 7, 8]);
  io.history[2].containers = 0;
  await rollback(io);
  assert.match(output(io), /--from 8 --to 6/);
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /not a version to go back to/);
  changedNothing(io);
  await rollback(io, { from: 8, to: 6 });
  await assert.rejects(releaseNext(io, { byMerge: true }), /paused/);
});

test("a version from before the database can be put back, without the role of the API", async () => {
  const io = withVersions([7, 8]);
  delete io.versions[7].taskRoleArn;
  io.versions[7].containerDefinitions[0].environment = [{ name: "PORT", value: "4000" }];
  await rollback(io, { from: 8, to: 7 });
  assert.equal(runs(io), 7);
});

test("says so when there is nothing to go back to", async () => {
  const io = withVersions([7]);
  await rollback(io);
  assert.match(output(io), /no lower version/);
});

test("changes nothing when it is not certain what runs", async () => {
  for (const change of [
    (io) => (io.service = undefined),
    (io) => (io.service.deployments = []),
    (io) => (io.service.deployments = [deployment(9, "IN_PROGRESS"), deployment(8, "COMPLETED", "ACTIVE")]),
    (io) => (io.service.deployments = [deployment(9, "FAILED"), deployment(8, "COMPLETED", "ACTIVE")]),
    (io) => (io.tasks = []),
    (io) => (io.tasks = [container(7, tagFor(7))]),
  ]) {
    for (const versions of [{}, { from: 8, to: 7 }]) {
      const io = withVersions([7, 8]);
      change(io);
      await assert.rejects(rollback(io, versions));
      changedNothing(io);
    }
  }
});

test("a service that changes during the checks of a rollback is left alone", async () => {
  const io = withVersions([6, 7, 8]);
  const run = io.run;
  io.run = (program, args, options) => {
    if (args[1] === "describe-images") io.onUpdate(6);
    return run(program, args, options);
  };
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /changed meanwhile/);
  changedNothing(io);
});

test("reads a long history in pages and groups, each version once", async () => {
  const io = withVersions([...Array.from({ length: 45 }, (_item, index) => index + 1), 44, 45]);
  io.pageSize = 10;
  await rollback(io);
  assert.match(output(io), /--from 45 --to 44/);
  assert.equal(output(io).match(/rainy-day-api:44 /g).length, 1);
  assert.equal(output(io).match(/Also there/g).length, 43);
});

for (const [name, key, answer] of [
  ["a missing deployment", "ecs describe-service-deployments", () => ({ serviceDeployments: [], failures: [{ reason: "MISSING" }] })],
  ["a missing revision", "ecs describe-service-revisions", () => ({ serviceRevisions: [] })],
  ["a missing list", "ecs list-service-deployments", () => ({})],
  ["a refused question", "ecs list-service-deployments", fails("AccessDeniedException")],
  [
    "a missing count",
    "ecs describe-service-deployments",
    (args) => ({
      serviceDeployments: wordsAfter(args, "--service-deployment-arns").map((arn) => ({
        serviceDeploymentArn: arn,
        createdAt: "2026-01-01T00:00:00Z",
        targetServiceRevision: { arn: "r-7" },
      })),
    }),
  ],
]) {
  test(`${name} in the history stops a rollback and a release, and still says what runs`, async () => {
    for (const command of [(io) => rollback(io, { from: 8, to: 7 }), release]) {
      const io = withVersions([7, 8], { [key]: answer });
      await assert.rejects(command(io));
      changedNothing(io);
      assert.match(output(io), /Running now: rainy-day-api:8[\s\S]*unknown whether automatic releases are paused/);
    }
  });
}

for (const command of ["describe-service-deployments", "describe-service-revisions"]) {
  test(`a failure that ${command} reports next to complete records stops a rollback and a release`, async () => {
    for (const start of [(io) => rollback(io, { from: 8, to: 7 }), release]) {
      const io = withVersions([7, 8]);
      const run = io.run;
      io.run = (program, args, options) => {
        const answer = run(program, args, options);
        if (args[1] !== command) return answer;
        return JSON.stringify({ ...JSON.parse(answer), failures: [{ reason: "MISSING" }] });
      };
      await assert.rejects(start(io), /could not read all earlier deployments/);
      changedNothing(io);
    }
  });
}

test("a refused question about a version stops instead of skipping it", async () => {
  const io = withVersions([6, 7, 8], { "ecs describe-task-definition": fails("An error occurred (AccessDeniedException)") });
  await assert.rejects(rollback(io), /AccessDenied/);
});

test("a rollback that ECS takes back says what runs", async () => {
  const io = withVersions([7, 8]);
  io.onUpdate = () => {};
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /deployment of rainy-day-api:7 failed/);
  assert.match(output(io), /Running now: rainy-day-api:8[\s\S]*not paused/);
});

test("a rollback whose public check fails says that it is live and paused", async () => {
  const io = withVersions([7, 8]);
  io.fetch = async () => new Response("", { status: 503 });
  await assert.rejects(rollback(io, { from: 8, to: 7 }), /no healthy answer/);
  assert.match(output(io), /Running now: rainy-day-api:7[\s\S]*are paused/);
});

test("a run on a computer asks for a note, a run on GitHub does not", async () => {
  for (const onGitHub of [false, true]) {
    const io = withVersions([7, 8]);
    io.onGitHub = onGitHub;
    await rollback(io, { from: 8, to: 7 });
    await releaseNext(io, { byMerge: false });
    assert.equal((output(io).match(/Write down: \d{4}-.*Z, passed/g) ?? []).length, onGitHub ? 0 : 2);
  }
});

test("an unexpected image address is never printed", async () => {
  const io = withVersions([7, 8]);
  io.tasks[0].containers[0].image = "private.example.com/made-up-private";
  await assert.rejects(rollback(io, { from: 7, to: 6 }));
  assert.match(output(io), /image unknown/);
  assert.doesNotMatch(output(io), /private\.example|made-up-private/);
});

/** Production on GitHub, after staging has passed on what it tested. */
function afterApproval(answers = {}) {
  const io = fakeIo(answers);
  io.onGitHub = true;
  return io;
}

/** Git that knows only these pairs of an older and a newer commit. */
const history = (...pairs) => (args) => {
  const [, , older, newer] = args;
  if (older === newer.slice(0, older.length) || pairs.some(([a, b]) => older === a && newer === full(b))) return "";
  throw new Error("git merge-base failed.");
};

test("production starts the image that staging tested and never builds one", async () => {
  const io = afterApproval();
  await release(io);
  assert.equal(io.calls.filter((call) => call.program === "docker").length, 0);
  assert.equal(ran(io, "aws", "get-login-password").length, 0);
  assert.match(output(io), /live on production: rainy-day-api:6 with image b+/);

  for (const missing of [afterApproval(), fakeIo()]) {
    missing.images.delete(NEW);
    await assert.rejects(release(missing), /not uploaded. Release this commit to staging first/);
    changedNothing(missing);
    assert.equal(ran(missing, "docker", "build").length, 0);
  }
});

for (const [name, change, message] of [
  ["another commit", (io) => (io.staging.commit = full(OLD)), /not the commit that staging tested/],
  ["no commit", (io) => (io.staging.commit = undefined), /not the commit that staging tested/],
  ["an earlier attempt", (io) => (io.attempt = "2"), /Start a new run/],
  ["no attempt", (io) => (io.staging.attempt = io.attempt = undefined), /Start a new run/],
  ["another template", (io) => (io.staging.template = "2"), /template of production changed/],
  ["no template", (io) => (io.staging.template = undefined), /template of production changed/],
]) {
  test(`production on GitHub refuses ${name}`, async () => {
    const io = afterApproval();
    change(io);
    await assert.rejects(release(io), message);
    changedNothing(io);
  });
}

test("a retry of production alone after a rollback stops, a new run by hand goes on", async () => {
  const io = withVersions([7, 8, 7]);
  io.onGitHub = true;
  io.attempt = "2";
  await assert.rejects(releaseNext(io, { byMerge: false }), /Start a new run/);
  assert.equal(runs(io), 7);
  io.staging.attempt = "2";
  await releaseNext(io, { byMerge: false });
  assert.equal(runs(io), 9);
});

test("production never replaces newer code with older or unrelated code", async () => {
  const io = afterApproval({ "git merge-base": history([NEW, OLD]) });
  await assert.rejects(release(io), /b+ does not contain the live commit a+/);
  changedNothing(io);

  const newer = afterApproval({ "git merge-base": history([OLD, NEW]) });
  await release(newer);
  assert.equal(runs(newer), 6);
  await release(newer);
  assert.equal(runs(newer), 6);
});

test("of two releases that start from the same version, the older one stops", async () => {
  // Both were approved. The newer one finished while the older one waited.
  const older = afterApproval({ "git rev-parse": on(OLD), "git merge-base": history([OLD, NEW]) });
  older.staging.commit = full(OLD);
  older.versions[6] = versionFrom({ ...template(), tags: TAGS }, `${REPO}:${NEW}`);
  older.onUpdate(6);
  await assert.rejects(release(older), /does not contain/);
  assert.equal(runs(older), 6);
  changedNothing(older);
});

test("after a failed deployment the containers say which commit is live", async () => {
  for (const [pairs, expected] of [[[[OLD, NEW]], 6], [[], 5]]) {
    const io = afterApproval({ "git merge-base": history(...pairs) });
    io.service.deployments = [deployment(9, "FAILED"), deployment(5, "COMPLETED", "ACTIVE")];
    const result = release(io);
    await (expected === 6 ? result : assert.rejects(result, /does not contain/));
    assert.equal(runs(io), expected);
  }
});

test("when nobody knows what is live, only the newest main goes on, and only by hand", async () => {
  const unknown = (newest) => {
    const io = afterApproval({ "git ls-remote": () => `${full(newest)}\trefs/heads/main` });
    io.service.deployments = [deployment(9, "FAILED")];
    io.tasks = [];
    return io;
  };
  const old = unknown(OLD);
  await assert.rejects(release(old), /only the newest main/);
  changedNothing(old);

  const byMerge = unknown(NEW);
  byMerge.startedByMerge = true;
  await assert.rejects(release(byMerge), /by hand/);
  changedNothing(byMerge);

  await release(unknown(NEW));
});

test("a person needs --without-staging for production, GitHub refuses it", async () => {
  const io = fakeIo();
  await assert.rejects(release(io, { withoutStaging: false }), /released on GitHub, after staging/);
  changedNothing(io);
  const github = afterApproval();
  await assert.rejects(release(github, { withoutStaging: true }), /only on a person's computer/);
  changedNothing(github);
});

test("an emergency release takes only the newest main", async () => {
  const branch = fakeIo({ "git rev-parse": (args) => (args.includes("--abbrev-ref") ? "feature/made-up" : full(NEW)) });
  await assert.rejects(release(branch), /only main/);
  changedNothing(branch);

  const behind = fakeIo({ "git ls-remote": () => `${full(OLD)}\trefs/heads/main` });
  await assert.rejects(release(behind), /not the newest main/);
  changedNothing(behind);

  const offline = fakeIo({ "git ls-remote": fails("no connection") });
  await release(offline);
  assert.match(output(offline), /main that this computer saw last/);
});

test("staging passes on what production needs, and reads nothing else of production", async () => {
  const io = fakeIo({}, "staging");
  io.onGitHub = true;
  await release(io);
  assert.deepEqual(io.handedOver, { commit: full(NEW), template: 3 });
  const ofProduction = io.calls.filter((call) => call.program === "aws" && call.args.some((word) => /^rainy-day-api(?!-staging)(-|:|$)/.test(word)));
  // The repository of the images has this name too, and is shared.
  assert.deepEqual(
    ofProduction.filter((call) => call.args[0] === "ecs").map((call) => call.args.slice(1, 4)),
    [["describe-task-definition", "--task-definition", "rainy-day-api-template"]],
  );
});

test("staging never asks about the pause, also after a failure", async () => {
  const io = fakeIo({}, "staging");
  io.startedByMerge = true;
  io.history.push({ number: 9, containers: 1 });
  await release(io);
  assert.equal(runs(io), 6);
  assert.equal(ran(io, "aws", "list-service-deployments").length, 0);

  const failing = fakeIo({ "docker push": fails("docker push failed") }, "staging");
  await assert.rejects(release(failing), /push failed/);
  assert.equal(ran(failing, "aws", "list-service-deployments").length, 0);
  assert.doesNotMatch(output(failing), /paused/);
});

test("production never uses a name of staging", async () => {
  const io = afterApproval();
  await release(io);
  await rollback(io);
  assert.ok(io.calls.every((call) => !call.args.some((word) => word.includes("staging"))));
});

test("unexpected text in what AWS returns is never printed", async () => {
  const io = afterApproval({ "ecs update-service": fails("made-up failure") });
  io.tasks[0].taskDefinitionArn = `${ARN}/made-up-private:1`;
  const run = io.run;
  io.run = (program, args, options) => {
    if (args[1] === "list-tasks") io.service.deployments = [{ ...deployment(5), taskDefinition: "made-up-private", rolloutState: "made-up-private" }];
    return run(program, args, options);
  };
  await assert.rejects(release(io));
  assert.match(output(io), /Running now: unknown[\s\S]*Newest deployment: unknown, unknown/);
  assert.doesNotMatch(output(io), /made-up-private/);
});

test("staging never replaces newer code with older, on GitHub and on a computer, before any migration", async () => {
  for (const onGitHub of [true, false]) {
    const io = fakeIo({ "git merge-base": history([NEW, OLD]) }, "staging");
    io.onGitHub = onGitHub;
    await assert.rejects(release(io), /b+ does not contain the live commit a+/);
    changedNothing(io);
    assert.equal(ran(io, "aws", "run-task").length, 0);
  }
  const newer = fakeIo({ "git merge-base": history([OLD, NEW]) }, "staging");
  await release(newer);
  assert.equal(runs(newer), 6);
});

test("staging from a computer takes only the newest main, and points to the workflow", async () => {
  const branch = fakeIo({ "git rev-parse": (args) => (args.includes("--abbrev-ref") ? "feature/made-up" : full(NEW)) }, "staging");
  await assert.rejects(release(branch), /Staging from a computer takes only main[\s\S]*gh workflow run release-api\.yml/);
  changedNothing(branch);

  const behind = fakeIo({ "git ls-remote": () => `${full(OLD)}\trefs/heads/main` }, "staging");
  await assert.rejects(release(behind), /not the newest main[\s\S]*gh workflow run release-api\.yml/);
  changedNothing(behind);
  assert.equal(ran(behind, "aws", "run-task").length, 0);

  // GitHub runs the newest main itself, and asks git nothing about it.
  const github = fakeIo({ "git ls-remote": fails("must not be asked") }, "staging");
  github.onGitHub = true;
  await release(github);
  assert.equal(runs(github), 6);
});
