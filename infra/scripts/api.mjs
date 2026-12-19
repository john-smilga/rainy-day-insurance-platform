// The command that releases the API: it uploads the image of the newest commit and tells ECS to run it.
// GitHub and a person use the same command. Everything that reaches outside (programs, network, clock)
// is passed in, so tests can replace it.

import { isDeepStrictEqual } from "node:util";
import { PublicError, REGION, refuseUncommitted, waitFor } from "./common.mjs";

const CLUSTER = "rainy-day";
const SERVICE = "rainy-day-api";
const REPOSITORY = "rainy-day-api";
const FAMILY = "rainy-day-api";
const TEMPLATE = "rainy-day-api-template";
const TEMPLATE_TAG = "set-by-release";
const CONTAINER = "api";
const EXECUTION_ROLE = "rainy-day-api-execution";
const PROJECT = "rainy-day-insurance-platform";
const HEALTH_ADDRESSES = ["https://rainydayplatform.com/health", "https://api.rainydayplatform.com/health"];

const TRANSFER_TIMEOUT_MS = 15 * 60_000;
const DEPLOY_TIMEOUT_MS = 15 * 60_000;
const CHECK_TIMEOUT_MS = 60_000;
// ECS can take a moment to show a change, so one answer without the new deployment proves nothing.
const MISSING_TIMEOUT_MS = 60_000;
const READ_ATTEMPTS = 3;
const READ_PAUSE_MS = 2_000;

// What AWS adds when it describes a task definition, and refuses when one is registered.
const ADDED_BY_AWS = [
  "taskDefinitionArn",
  "revision",
  "status",
  "requiresAttributes",
  "compatibilities",
  "registeredAt",
  "registeredBy",
  "deregisteredAt",
  "deleteRequestedAt",
];

function aws(io, args) {
  const out = io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]);
  return out ? JSON.parse(out) : {};
}

/** "rainy-day-api:12" from the full AWS address of a version. */
const shortName = (taskDefinitionArn) => taskDefinitionArn.split("/").at(-1);

const tagOf = (image) => image.slice(image.lastIndexOf(":") + 1);

/** The ECS service, or nothing when there is none. Any other answer is an error. */
function describeService(io) {
  let answer;
  try {
    answer = aws(io, ["ecs", "describe-services", "--cluster", CLUSTER, "--services", SERVICE]);
  } catch (error) {
    if (error.message.includes("ClusterNotFoundException")) return undefined;
    throw error;
  }
  const { services = [], failures = [] } = answer;
  const service = services.find((item) => item.status === "ACTIVE");
  if (service) return service;
  // AWS still lists a deleted service for a while, as INACTIVE.
  if (failures.length > 0 ? failures.every((item) => item.reason === "MISSING") : services[0]?.status === "INACTIVE") {
    return undefined;
  }
  throw new PublicError(`AWS gave an unexpected answer about the service ${SERVICE}.`);
}

const primaryDeployment = (service) => (service.deployments ?? []).find((item) => item.status === "PRIMARY");

const isDeploying = (service) =>
  (service.deployments ?? []).some((item) => !["COMPLETED", "FAILED"].includes(item.rolloutState));

function describeTaskDefinition(io, name) {
  const args = ["ecs", "describe-task-definition", "--task-definition", name, "--include", "TAGS"];
  const { taskDefinition, tags = [] } = aws(io, args);
  return { ...taskDefinition, tags };
}

/** Every listed task, or an error. A task can end between the two questions, so it asks again. */
async function describeTasks(io) {
  const args = ["ecs", "list-tasks", "--cluster", CLUSTER, "--service-name", SERVICE, "--desired-status", "RUNNING"];
  for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt += 1) {
    const { taskArns = [] } = aws(io, args);
    if (taskArns.length === 0) return [];
    const { tasks = [] } = aws(io, ["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", ...taskArns]);
    if (tasks.length === taskArns.length) return tasks;
    await io.sleep(READ_PAUSE_MS);
  }
  throw new PublicError("AWS gave an incomplete answer about the running containers.");
}

/** The running containers of the API, each with its version, image and health. */
async function runningContainers(io) {
  const tasks = await describeTasks(io);
  return tasks
    .filter((task) => task.lastStatus === "RUNNING")
    .map((task) => {
      const container = (task.containers ?? []).find((item) => item.name === CONTAINER);
      return {
        taskDefinition: task.taskDefinitionArn,
        image: container?.image,
        healthy: task.healthStatus === "HEALTHY" && container?.healthStatus === "HEALTHY",
      };
    });
}

/** Terraform's template, after checking that it is the one this command knows how to release. */
function readTemplate(io, repositoryUri) {
  const template = describeTaskDefinition(io, TEMPLATE);
  const containers = template.containerDefinitions ?? [];
  const problems = [
    [template.family === TEMPLATE, "its family"],
    [containers.length === 1 && containers[0].name === CONTAINER, "its container"],
    [containers[0]?.image === `${repositoryUri}:${TEMPLATE_TAG}`, "its image"],
    [(template.executionRoleArn ?? "").endsWith(`:role/${EXECUTION_ROLE}`), "its execution role"],
    [template.taskRoleArn === undefined, "a role for the API itself"],
    // The role on GitHub may set this tag and no other.
    [template.tags.length === 1 && template.tags[0].key === "Project" && template.tags[0].value === PROJECT, "its tags"],
  ].filter(([fine]) => !fine);
  if (problems.length > 0) {
    throw new PublicError(`The template ${TEMPLATE} is not as expected: ${problems.map(([, what]) => what).join(", ")}.`);
  }
  return template;
}

/** What has to be registered to get this definition, without what AWS adds. */
function registration(definition) {
  const tags = [...definition.tags].sort((a, b) => a.key.localeCompare(b.key));
  return { ...Object.fromEntries(Object.entries(definition).filter(([key]) => !ADDED_BY_AWS.includes(key))), tags };
}

/** The template as a version of the API: only the family and the image differ. */
export function versionFrom(template, image) {
  return {
    ...registration(template),
    family: FAMILY,
    containerDefinitions: template.containerDefinitions.map((container) => ({ ...container, image })),
  };
}

function register(io, version) {
  const args = ["ecs", "register-task-definition", "--cli-input-json", JSON.stringify(version)];
  return aws(io, args).taskDefinition.taskDefinitionArn;
}

function imageExists(io, tag) {
  try {
    aws(io, ["ecr", "describe-images", "--repository-name", REPOSITORY, "--image-ids", `imageTag=${tag}`]);
    return true;
  } catch (error) {
    if (error.message.includes("ImageNotFoundException")) return false;
    throw error;
  }
}

function uploadImage(io, repositoryUri, tag) {
  if (imageExists(io, tag)) {
    io.log(`Image ${tag} is already uploaded.`);
    return;
  }
  const image = `${repositoryUri}:${tag}`;
  io.log(`Building image ${tag}.`);
  const build = ["build", "--platform", "linux/arm64", "--provenance=false", "-f", "apps/api/Dockerfile", "-t", image, "."];
  io.run("docker", build, { show: true, timeoutMs: TRANSFER_TIMEOUT_MS });
  const password = io.run("aws", ["ecr", "get-login-password", "--region", REGION]);
  io.run("docker", ["login", "--username", "AWS", "--password-stdin", repositoryUri.split("/")[0]], { input: password });
  io.run("docker", ["push", image], { show: true, timeoutMs: TRANSFER_TIMEOUT_MS });
  io.log(`Uploaded image ${tag}.`);
}

/** Tells the service to run this version and waits until ECS has finished. */
async function deploy(io, taskDefinition) {
  const name = shortName(taskDefinition);
  const args = ["ecs", "update-service", "--cluster", CLUSTER, "--service", SERVICE, "--task-definition", taskDefinition];
  const started = primaryDeployment(aws(io, args).service ?? {});
  if (started?.taskDefinition !== taskDefinition) throw new PublicError(`ECS did not start a deployment of ${name}.`);
  io.log(`ECS is starting ${name}.`);

  let lastSeen = io.now();
  await waitFor(
    io,
    DEPLOY_TIMEOUT_MS,
    () => {
      const deployments = describeService(io)?.deployments ?? [];
      const ours = deployments.find((item) => item.id === started.id);
      if (ours) lastSeen = io.now();
      // ECS drops a failed deployment from the list once it has gone back to the one before.
      const gone = !ours && io.now() - lastSeen >= MISSING_TIMEOUT_MS;
      if (gone || ours?.rolloutState === "FAILED") throw new PublicError(`The deployment of ${name} failed.`);
      if (!ours) return false;
      return ours.rolloutState === "COMPLETED";
    },
    () => `The deployment of ${name} took too long. ECS may still be working on it.`,
  );
}

async function answersHealthy(io, url) {
  try {
    const response = await io.fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    const body = await response.json();
    return response.status === 200 && body.status === "ok" && body.service === "api";
  } catch {
    // Not reachable yet.
    return false;
  }
}

/** Whether the version runs, is healthy and answers visitors. */
async function check(io, taskDefinition, image) {
  await waitFor(
    io,
    CHECK_TIMEOUT_MS,
    async () =>
      (await runningContainers(io)).some(
        (item) => item.taskDefinition === taskDefinition && item.image === image && item.healthy,
      ),
    () => `No healthy container runs ${shortName(taskDefinition)} with image ${tagOf(image)}.`,
  );
  for (const url of HEALTH_ADDRESSES) {
    await waitFor(
      io,
      CHECK_TIMEOUT_MS,
      () => answersHealthy(io, url),
      () => `${url} gives no healthy answer.`,
    );
  }
}

/** Says what AWS shows right now, because a failed release does not tell which version runs. */
async function reportState(io) {
  try {
    const containers = (await runningContainers(io)).map(
      ({ taskDefinition, image, healthy }) =>
        `${shortName(taskDefinition)} (image ${image ? tagOf(image) : "unknown"}, ${healthy ? "healthy" : "not healthy"})`,
    );
    io.log(`Running now: ${containers.join(", ") || "nothing"}.`);
    const deployment = primaryDeployment(describeService(io) ?? {});
    if (deployment) io.log(`Newest deployment: ${shortName(deployment.taskDefinition)}, ${deployment.rolloutState}.`);
  } catch {
    io.log("AWS could not be read, so the running version is unknown.");
  }
}

/** Refuses a first setup where an ordinary release is the right thing. */
async function checkFirstSetup(io, service, { emptyAccount }) {
  if (io.onGitHub) throw new PublicError("--first-setup works only on a person's computer.");
  if (!service) {
    if (!emptyAccount) {
      throw new PublicError(
        "There is no service. If it never existed, add --empty-account. " +
          "If it did, create it again with the last version that worked, see COMMANDS.md.",
      );
    }
    return;
  }
  const worked = (service.deployments ?? []).some((item) => item.rolloutState === "COMPLETED");
  const failed = primaryDeployment(service)?.rolloutState === "FAILED";
  if (worked || isDeploying(service) || (await runningContainers(io)).some((item) => item.healthy)) {
    throw new PublicError("The service works or is being deployed. Use an ordinary release.");
  }
  if (!failed) throw new PublicError("AWS does not show that the first deployment failed. Nothing was registered.");
}

const sameDeployment = (before, after) =>
  after !== undefined &&
  !isDeploying(after) &&
  primaryDeployment(before)?.id === primaryDeployment(after)?.id &&
  before.taskDefinition === after.taskDefinition;

/** Uploads the image and returns it with the version that runs it, ready to be registered. */
function prepareVersion(io, tag) {
  const { repositories = [] } = aws(io, ["ecr", "describe-repositories", "--repository-names", REPOSITORY]);
  const repositoryUri = repositories[0]?.repositoryUri;
  if (!repositoryUri) throw new PublicError(`AWS gave no address for the repository ${REPOSITORY}.`);
  const image = `${repositoryUri}:${tag}`;
  const version = versionFrom(readTemplate(io, repositoryUri), image);
  uploadImage(io, repositoryUri, tag);
  return { image, version };
}

async function releaseToService(io, tag) {
  const service = describeService(io);
  if (!service) throw new PublicError("There is no service to release to. See the first setup in COMMANDS.md.");
  const running = primaryDeployment(service);
  if (!running?.id || !running.taskDefinition) {
    throw new PublicError("AWS did not say which version the service runs. Nothing was released.");
  }
  if (isDeploying(service)) throw new PublicError("Another deployment is in progress. Wait until it has finished.");
  const { image, version } = prepareVersion(io, tag);
  if (!sameDeployment(service, describeService(io))) {
    throw new PublicError("The service changed during the build, so someone else released. Nothing was released.");
  }

  let target = running.taskDefinition;
  const unchanged =
    running.rolloutState === "COMPLETED" &&
    isDeepStrictEqual(registration(describeTaskDefinition(io, target)), version);
  if (unchanged) {
    io.log(`${shortName(target)} with image ${tag} already runs.`);
  } else {
    target = register(io, version);
    io.log(`Registered ${shortName(target)} with image ${tag}.`);
    await deploy(io, target);
  }
  await check(io, target, image);
  io.log(`The API is live: ${shortName(target)} with image ${tag}.`);
}

/** Releases the current commit. With `firstSetup`, only prepares the version Terraform needs. */
export async function release(io, { firstSetup = false, emptyAccount = false } = {}) {
  refuseUncommitted(io, "the image");
  const tag = io.run("git", ["rev-parse", "--short=12", "HEAD"]).slice(0, 12);

  if (firstSetup) {
    await checkFirstSetup(io, describeService(io), { emptyAccount });
    const name = shortName(register(io, prepareVersion(io, tag).version));
    io.log(`Registered ${name}. Give it to Terraform: -var api_task_definition=${name}`);
    return;
  }

  try {
    await releaseToService(io, tag);
  } catch (error) {
    await reportState(io);
    throw error;
  }
}
