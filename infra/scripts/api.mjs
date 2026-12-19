// The three commands that release the API and turn it on and off.
// Everything that reaches outside (programs, network, clock, files) is passed in, so tests can replace it.

const REGION = "us-east-1";
const CLUSTER = "rainy-day";
const SERVICE = "rainy-day-api";
const REPOSITORY = "rainy-day-api";
const PORT = 4000;

const POLL_MS = 5_000;
const TIMEOUT_MS = 10 * 60_000;
const TRANSFER_TIMEOUT_MS = 15 * 60_000;

function aws(io, args) {
  const out = io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]);
  return out ? JSON.parse(out) : {};
}

function terraformOutput(io, name) {
  let value;
  try {
    value = io.run("terraform", ["-chdir=infra", "output", "-raw", name]);
  } catch (error) {
    throw new Error(`Terraform has no "${name}" yet. Apply the infrastructure first. ${error.message}`);
  }
  if (!value) throw new Error(`Terraform has no "${name}" yet. Apply the infrastructure first.`);
  return value;
}

function describeService(io) {
  const { services = [] } = aws(io, ["ecs", "describe-services", "--cluster", CLUSTER, "--services", SERVICE]);
  const service = services.find((item) => item.status === "ACTIVE");
  if (!service) throw new Error(`The ECS service ${SERVICE} does not exist. Apply the infrastructure first.`);
  return service;
}

function setCount(io, count) {
  aws(io, ["ecs", "update-service", "--cluster", CLUSTER, "--service", SERVICE, "--desired-count", String(count)]);
}

function listTasks(io, desiredStatus) {
  const args = ["ecs", "list-tasks", "--cluster", CLUSTER, "--service-name", SERVICE, "--desired-status", desiredStatus];
  return aws(io, args).taskArns ?? [];
}

function describeTasks(io, arns) {
  if (arns.length === 0) return [];
  return aws(io, ["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", ...arns]).tasks ?? [];
}

function primaryDeployment(service) {
  return (service.deployments ?? []).find((item) => item.status === "PRIMARY");
}

/** Calls `check` until it returns something, or fails with the message from `onTimeout`. */
async function waitFor(io, check, onTimeout) {
  const deadline = io.now() + TIMEOUT_MS;
  for (;;) {
    const result = check();
    if (result) return result;
    if (io.now() >= deadline) throw new Error(onTimeout());
    await io.sleep(POLL_MS);
  }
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

/** Replaces the image tag in the text of the Terraform variable file and leaves the rest alone. */
export function withImageTag(text, tag) {
  const line = `image_tag = "${tag}"`;
  if (/^[ \t]*image_tag[ \t]*=.*$/m.test(text)) return text.replace(/^[ \t]*image_tag[ \t]*=.*$/m, line);
  return text === "" || text.endsWith("\n") ? `${text}${line}\n` : `${text}\n${line}\n`;
}

function imageTagOf(io, taskDefinition) {
  const args = ["ecs", "describe-task-definition", "--task-definition", taskDefinition];
  const image = aws(io, args).taskDefinition.containerDefinitions[0].image;
  return image.slice(image.lastIndexOf(":") + 1);
}

function healthyTask(io, taskDefinition) {
  return describeTasks(io, listTasks(io, "RUNNING")).find(
    (task) =>
      task.taskDefinitionArn === taskDefinition && task.lastStatus === "RUNNING" && task.healthStatus === "HEALTHY",
  );
}

/** The released version, if its image exists, and whether a healthy task proves that it works. */
function releasedVersion(io) {
  const deployment = primaryDeployment(describeService(io));
  if (deployment?.rolloutState !== "COMPLETED") return undefined;

  const tag = imageTagOf(io, deployment.taskDefinition);
  // Before the first push the service already names an image that was never uploaded.
  if (!imageExists(io, tag)) return undefined;
  // A service that is turned off counts as completed without ever starting a task.
  return { tag, proven: healthyTask(io, deployment.taskDefinition) !== undefined };
}

/** Builds the image of the current commit, uploads it and hands its tag to Terraform. */
export async function push(io) {
  if (io.run("git", ["status", "--porcelain"])) {
    throw new Error("There are uncommitted changes. Commit them first, so the image matches a commit.");
  }
  const tag = io.run("git", ["rev-parse", "--short=12", "HEAD"]).slice(0, 12);
  const variables = io.readVariables();
  const repository = terraformOutput(io, "repository_url");
  const image = `${repository}:${tag}`;
  const released = releasedVersion(io);

  if (imageExists(io, tag)) {
    io.log(`Image ${tag} is already uploaded.`);
  } else {
    const build = ["build", "--platform", "linux/arm64", "--provenance=false", "-f", "apps/api/Dockerfile", "-t", image, "."];
    io.run("docker", build, { show: true, timeoutMs: TRANSFER_TIMEOUT_MS });
    const password = io.run("aws", ["ecr", "get-login-password", "--region", REGION]);
    io.run("docker", ["login", "--username", "AWS", "--password-stdin", repository.split("/")[0]], { input: password });
    io.run("docker", ["push", image], { show: true, timeoutMs: TRANSFER_TIMEOUT_MS });
    io.log(`Uploaded image ${tag}.`);
  }

  io.writeVariables(withImageTag(variables, tag));
  io.log(`infra/terraform.tfvars now names ${tag}. Run a Terraform plan and apply to release it.`);
  if (!released) io.log("There is no proven earlier version to roll back to.");
  else if (released.tag === tag) io.log("This version is already released.");
  else if (released.proven) io.log(`To roll back, set image_tag to ${released.tag}.`);
  else io.log(`The version released before is ${released.tag}, but no healthy task is running to prove that it works.`);
}

function publicIp(io, task) {
  const details = (task.attachments ?? []).flatMap((item) => item.details ?? []);
  const networkInterface = details.find((item) => item.name === "networkInterfaceId")?.value;
  if (!networkInterface) throw new Error("The running task has no network interface.");

  const args = ["ec2", "describe-network-interfaces", "--network-interface-ids", networkInterface];
  const ip = aws(io, args).NetworkInterfaces?.[0]?.Association?.PublicIp;
  if (!ip) throw new Error("The running task has no public address.");
  return ip;
}

async function answers(io, url) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await io.sleep(POLL_MS);
    try {
      const response = await io.fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (response.ok) return true;
    } catch {
      // Not reachable yet: try again.
    }
  }
  return false;
}

/** Why the newest stopped task ended, such as a failed image download or health check. */
function lastStopReason(io) {
  const stopped = describeTasks(io, listTasks(io, "STOPPED"));
  stopped.sort((a, b) => String(b.stoppedAt ?? "").localeCompare(String(a.stoppedAt ?? "")));
  return stopped[0]?.stoppedReason ?? "";
}

/** Turns the API on, checks that the released version is the one running, and prints its address. */
export async function turnOn(io) {
  const expected = terraformOutput(io, "task_definition_arn");

  const checkVersion = (service) => {
    if (primaryDeployment(service)?.taskDefinition !== expected) {
      throw new Error(
        "ECS is not using the version Terraform released. It went back to an earlier one, or the last apply did not finish.",
      );
    }
  };

  checkVersion(describeService(io));
  const tag = imageTagOf(io, expected);
  if (!imageExists(io, tag)) {
    throw new Error(`Image ${tag} is not uploaded. Run pnpm api:push, then a Terraform plan and apply.`);
  }
  setCount(io, 1);
  io.log("Starting the API. This takes a minute or two.");

  let lastEvent = "";
  const task = await waitFor(
    io,
    () => {
      const service = describeService(io);
      lastEvent = service.events?.[0]?.message ?? "";
      checkVersion(service);
      const deployment = primaryDeployment(service);
      if (deployment.rolloutState === "FAILED") throw new Error(`The release failed. ${lastEvent}`.trim());
      if (deployment.rolloutState !== "COMPLETED") return undefined;
      return healthyTask(io, expected);
    },
    () =>
      "The API did not become healthy in time. It is still turned on; run pnpm api:off to stop it. " +
      `${lastEvent} ${lastStopReason(io)}`.trim(),
  );

  const url = `http://${publicIp(io, task)}:${PORT}`;
  if (!(await answers(io, `${url}/health`))) {
    throw new Error(
      `The API is healthy on AWS, but ${url} does not answer from here. ` +
        "Your own public IP address has probably changed: update allowed_cidr in infra/terraform.tfvars, then plan and apply.",
    );
  }
  io.log(`The API is on: ${url}/health`);
}

/** Turns the API off and waits until every task has really stopped. */
export async function turnOff(io) {
  const seen = new Set([...listTasks(io, "RUNNING"), ...listTasks(io, "STOPPED")]);
  setCount(io, 0);
  io.log("Stopping the API.");

  await waitFor(
    io,
    () => {
      const service = describeService(io);
      // A stopping task leaves the RUNNING list before it has ended.
      for (const arn of [...listTasks(io, "RUNNING"), ...listTasks(io, "STOPPED")]) seen.add(arn);
      const active = describeTasks(io, [...seen]).some((task) => task.lastStatus !== "STOPPED");
      return !active && service.desiredCount === 0 && service.runningCount === 0 && service.pendingCount === 0;
    },
    () => "The API did not stop in time. Run pnpm api:off again to keep waiting.",
  );
  io.log("The API is off.");
}
