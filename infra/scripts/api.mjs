// The commands that change which version of the API runs. A release uploads the image of the newest commit and
// tells ECS to run it. A rollback tells ECS to run an earlier version again. GitHub and a person use the same commands. Everything that reaches outside (programs, network, clock)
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
const TASK_ROLE = "rainy-day-api-task";
const PROJECT = "rainy-day-insurance-platform";
const HEALTH_ADDRESSES = ["https://rainydayplatform.com/health", "https://api.rainydayplatform.com/health"];

const TRANSFER_TIMEOUT_MS = 15 * 60_000;
const DEPLOY_TIMEOUT_MS = 15 * 60_000;
const CHECK_TIMEOUT_MS = 60_000;
// ECS can take a moment to show a change, so one answer without the new deployment proves nothing.
const MISSING_TIMEOUT_MS = 60_000;
const READ_ATTEMPTS = 3;
const READ_PAUSE_MS = 2_000;
// The most addresses AWS accepts in one question about deployments or revisions.
const DESCRIBE_LIMIT = 20;

const HOW_TO_GO_ON =
  "Once the fix is in main, and on AWS too if it changes the template in infra/ecs.tf, start a release by hand: " +
  "gh workflow run release-api.yml --ref main";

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

/** The number of a version of the API, or nothing for any other task definition. */
function numberOf(taskDefinitionArn) {
  const [, family, number] = /:task-definition\/([^:/]+):([1-9][0-9]*)$/.exec(taskDefinitionArn ?? "") ?? [];
  return family === FAMILY ? Number(number) : undefined;
}

/** The commit an image was built from, or nothing when its tag is no commit. */
const commitOf = (image) => /:([0-9a-f]{12})$/.exec(image ?? "")?.[1];

/** An image as it may be shown. Anything but a commit may be private. */
const shownImage = (image) => commitOf(image) ?? "unknown";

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
    // In the same account as the other role.
    [template.taskRoleArn === template.executionRoleArn?.replace(EXECUTION_ROLE, TASK_ROLE), "the role of the API itself"],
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
    const args = ["ecr", "describe-images", "--repository-name", REPOSITORY, "--image-ids", `imageTag=${tag}`];
    const { imageDetails = [] } = aws(io, args);
    return imageDetails.some((image) => (image.imageTags ?? []).includes(tag));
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
    () => `No healthy container runs ${shortName(taskDefinition)} with image ${shownImage(image)}.`,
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

/** Asks AWS about many addresses in groups and returns every answer by its address. */
function describeAll(io, command, flag, field, arns, arnOf) {
  const found = new Map();
  const distinct = [...new Set(arns)];
  for (let start = 0; start < distinct.length; start += DESCRIBE_LIMIT) {
    const group = distinct.slice(start, start + DESCRIBE_LIMIT);
    const answer = aws(io, ["ecs", command, flag, ...group]);
    if (answer.failures?.length) throw new PublicError("AWS could not read all earlier deployments.");
    for (const item of answer[field] ?? []) found.set(arnOf(item), item);
  }
  if (!distinct.every((arn) => found.has(arn))) {
    throw new PublicError("AWS gave an incomplete answer about earlier deployments.");
  }
  return found;
}

/**
 * The deployments that worked, newest first, each with its version. ECS also calls a deployment successful
 * when it had no container to start, so at least one must have run when it finished.
 */
function deploymentsThatWorked(io) {
  const list = ["ecs", "list-service-deployments", "--cluster", CLUSTER, "--service", SERVICE, "--status", "SUCCESSFUL"];
  const arns = [];
  let token;
  do {
    const answer = aws(io, token ? [...list, "--next-token", token] : list);
    if (!Array.isArray(answer.serviceDeployments)) {
      throw new PublicError("AWS gave an incomplete answer about earlier deployments.");
    }
    arns.push(...answer.serviceDeployments.map((item) => item.serviceDeploymentArn));
    token = answer.nextToken;
  } while (token);

  const details = describeAll(
    io,
    "describe-service-deployments",
    "--service-deployment-arns",
    "serviceDeployments",
    arns,
    (item) => item.serviceDeploymentArn,
  );
  const worked = [...details.values()]
    .map(({ createdAt, targetServiceRevision: target }) => ({
      revision: target?.arn,
      containers: target?.runningTaskCount,
      createdAt: new Date(createdAt).getTime(),
    }))
    .filter((item) => {
      if (!item.revision || !Number.isInteger(item.containers) || Number.isNaN(item.createdAt)) {
        throw new PublicError("AWS gave an incomplete answer about earlier deployments.");
      }
      return item.containers > 0;
    })
    .sort((a, b) => b.createdAt - a.createdAt);

  const revisions = describeAll(
    io,
    "describe-service-revisions",
    "--service-revision-arns",
    "serviceRevisions",
    worked.map((item) => item.revision),
    (item) => item.serviceRevisionArn,
  );
  return worked.map(({ revision }) => {
    const { taskDefinition } = revisions.get(revision);
    const number = numberOf(taskDefinition);
    if (!number) throw new PublicError("An earlier deployment ran something that is not a version of the API.");
    return { number, taskDefinition };
  });
}

/** Whether someone went back: an older version runs than the highest one that ever worked. */
const isPaused = (runningNumber, worked) => worked.some((item) => item.number > runningNumber);

/** Says whether a merge releases the API. */
function reportPause(io) {
  try {
    const running = primaryDeployment(describeService(io) ?? {});
    const number = running?.rolloutState === "COMPLETED" ? numberOf(running.taskDefinition) : undefined;
    if (!number) io.log("ECS shows no finished deployment, so it is unknown whether automatic releases are paused.");
    else io.log(`Automatic releases of the API are ${isPaused(number, deploymentsThatWorked(io)) ? "paused" : "not paused"}.`);
  } catch {
    io.log("The earlier deployments could not be read, so it is unknown whether automatic releases are paused.");
  }
}

/** Says what AWS shows right now, because a failed command does not tell which version runs. */
async function reportState(io) {
  try {
    const containers = (await runningContainers(io)).map(
      ({ taskDefinition, image, healthy }) =>
        `${shortName(taskDefinition)} (image ${shownImage(image)}, ${healthy ? "healthy" : "not healthy"})`,
    );
    io.log(`Running now: ${containers.join(", ") || "nothing"}.`);
    const deployment = primaryDeployment(describeService(io) ?? {});
    if (deployment) io.log(`Newest deployment: ${shortName(deployment.taskDefinition)}, ${deployment.rolloutState}.`);
  } catch {
    io.log("AWS could not be read completely, so the running version is unknown.");
  }
  reportPause(io);
}

/** GitHub keeps a record of its runs. A run on a computer leaves none, and it may be needed later. */
function remindToNote(io, result) {
  if (io.onGitHub) return;
  const time = new Date(io.now()).toISOString();
  io.log(
    `GitHub has no record of this run. Write down: ${time}, ${result}, and the version and image above. ` +
      "If ECS is still deploying, the result is unknown until it has finished.",
  );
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

function repositoryAddress(io) {
  const { repositories = [] } = aws(io, ["ecr", "describe-repositories", "--repository-names", REPOSITORY]);
  const repositoryUri = repositories[0]?.repositoryUri;
  if (!repositoryUri) throw new PublicError(`AWS gave no address for the repository ${REPOSITORY}.`);
  return repositoryUri;
}

/** Uploads the image and returns it with the version that runs it, ready to be registered. */
function prepareVersion(io, tag) {
  const repositoryUri = repositoryAddress(io);
  const image = `${repositoryUri}:${tag}`;
  const version = versionFrom(readTemplate(io, repositoryUri), image);
  uploadImage(io, repositoryUri, tag);
  return { image, version };
}

/**
 * Whether automatic releases are paused. A release that a merge started stops here when they are, and also when
 * ECS cannot tell which version runs. One that a person started goes on, so there is always a way forward.
 */
function checkPause(io, running) {
  const number = running.rolloutState === "COMPLETED" ? numberOf(running.taskDefinition) : undefined;
  if (!number) {
    if (!io.startedByMerge) return false;
    throw new PublicError("The newest deployment did not finish, so a merge does not release. Start a release by hand.");
  }
  const paused = isPaused(number, deploymentsThatWorked(io));
  if (paused && io.startedByMerge) {
    throw new PublicError(
      `Automatic releases are paused, because someone went back to ${shortName(running.taskDefinition)}. ${HOW_TO_GO_ON}`,
    );
  }
  return paused;
}

async function releaseToService(io, tag) {
  const service = describeService(io);
  if (!service) throw new PublicError("There is no service to release to. See the first setup in COMMANDS.md.");
  const running = primaryDeployment(service);
  if (!running?.id || !running.taskDefinition) {
    throw new PublicError("AWS did not say which version the service runs. Nothing was released.");
  }
  if (isDeploying(service)) throw new PublicError("Another deployment is in progress. Wait until it has finished.");
  const paused = checkPause(io, running);
  const { image, version } = prepareVersion(io, tag);
  if (!sameDeployment(service, describeService(io))) {
    throw new PublicError("The service changed during the build, so someone else released. Nothing was released.");
  }

  let target = running.taskDefinition;
  // While paused, the same version is registered again: only a higher number ends the pause.
  const unchanged =
    !paused &&
    running.rolloutState === "COMPLETED" &&
    isDeepStrictEqual(registration(describeTaskDefinition(io, target)), version);
  if (unchanged) {
    io.log(`${shortName(target)} with image ${tag} already runs.`);
  } else {
    target = register(io, version);
    io.log(`Registered ${shortName(target)} with image ${tag}.`);
    if (!sameDeployment(service, describeService(io))) {
      throw new PublicError(`The service changed meanwhile, so ${shortName(target)} was not started.`);
    }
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
    remindToNote(io, "failed");
    throw error;
  }
  remindToNote(io, "passed");
}

/** The version that runs for sure: ECS has finished deploying it and every running container has it. */
async function settledVersion(io, service) {
  if (isDeploying(service)) throw new PublicError("A deployment is in progress. Wait until it has finished.");
  const running = primaryDeployment(service);
  const number = numberOf(running?.taskDefinition);
  const containers = await runningContainers(io);
  if (
    !running?.id ||
    !number ||
    running.rolloutState !== "COMPLETED" ||
    containers.length === 0 ||
    containers.some((item) => item.taskDefinition !== running.taskDefinition)
  ) {
    throw new PublicError("ECS does not show one version that runs for sure. Nothing was changed.");
  }
  return { number, image: containers[0].image };
}

/** The image of an earlier version, when it can still be started. */
function startableImage(io, repositoryUri, taskDefinition) {
  let definition;
  try {
    definition = describeTaskDefinition(io, taskDefinition);
  } catch (error) {
    // AWS stops describing a version some time after it was switched off.
    if (/\(ClientException\).*Unable to describe task definition/.test(error.message)) return { usable: false };
    throw error;
  }
  const containers = definition.containerDefinitions ?? [];
  const image = containers[0]?.image;
  const commit = commitOf(image);
  const usable =
    definition.status === "ACTIVE" &&
    definition.family === FAMILY &&
    containers.length === 1 &&
    containers[0].name === CONTAINER &&
    commit !== undefined &&
    image === `${repositoryUri}:${commit}` &&
    imageExists(io, commit);
  return { usable, image };
}

/** Shows where a rollback could go. Changes nothing. */
function showChoices(io, running, worked, choices) {
  io.log(`Running: ${FAMILY}:${running.number} (image ${shownImage(running.image)}).`);
  if (isPaused(running.number, worked)) io.log("Automatic releases of the API are paused.");
  const repositoryUri = repositoryAddress(io);
  const checked = choices.map((item) => ({ ...item, ...startableImage(io, repositoryUri, item.taskDefinition) }));
  const best = checked.find((item) => item.usable && item.number < running.number);
  const describe = (item) =>
    `${FAMILY}:${item.number} (image ${shownImage(item.image)})${item.usable ? "" : ", cannot be used any more"}`;

  if (best) {
    io.log(`The last version that worked before it: ${describe(best)}.`);
    io.log("First check that the live web app works with it, see COMMANDS.md. Then go back with:");
    io.log(`  pnpm api:rollback --from ${running.number} --to ${best.number}`);
  } else {
    io.log("There is no lower version that worked and can still be used.");
  }
  for (const item of checked.filter((other) => other !== best)) io.log(`Also there: ${describe(item)}.`);
  io.log("Nothing was changed.");
}

async function goBack(io, { from, to }) {
  if ((from === undefined) !== (to === undefined)) throw new PublicError("Name both versions, or neither to see the choices.");
  const service = describeService(io);
  if (!service) throw new PublicError("There is no service. See COMMANDS.md for creating it again.");
  const running = await settledVersion(io, service);
  if (to !== undefined && from !== running.number) {
    throw new PublicError(`${FAMILY}:${from} does not run any more, ${FAMILY}:${running.number} does. Look at the choices again.`);
  }

  const worked = deploymentsThatWorked(io);
  // Only below the highest one that worked, because only then are automatic releases paused afterwards.
  const highest = Math.max(...worked.map((item) => item.number));
  const choices = worked.filter(
    ({ number }, index) =>
      number !== running.number && number < highest && worked.findIndex((item) => item.number === number) === index,
  );
  if (to === undefined) {
    showChoices(io, running, worked, choices);
    return false;
  }

  const choice = choices.find((item) => item.number === to);
  if (!choice) {
    throw new PublicError(
      `${FAMILY}:${to} is not a version to go back to: it runs already, never worked, or is the newest one that worked. ` +
        "The newest comes back with a release started by hand.",
    );
  }
  const { usable, image } = startableImage(io, repositoryAddress(io), choice.taskDefinition);
  if (!usable) throw new PublicError(`${FAMILY}:${to} or its image is no longer there. Nothing was changed.`);
  if (!sameDeployment(service, describeService(io))) {
    throw new PublicError("The service changed meanwhile. Nothing was changed. Look at the choices again.");
  }
  await deploy(io, choice.taskDefinition);
  await check(io, choice.taskDefinition, image);
  io.log(`The API is back on ${FAMILY}:${to} with image ${shownImage(image)}. Automatic releases are paused. ${HOW_TO_GO_ON}`);
  return true;
}

/** Puts an earlier version back live. Without versions it only shows the choices. */
export async function rollback(io, { from, to } = {}) {
  let switched;
  try {
    switched = await goBack(io, { from, to });
  } catch (error) {
    await reportState(io);
    if (from !== undefined && to !== undefined) remindToNote(io, "failed");
    throw error;
  }
  if (switched) remindToNote(io, "passed");
}
