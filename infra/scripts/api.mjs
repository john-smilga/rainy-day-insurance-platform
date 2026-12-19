// The three commands that release the API and turn it on and off.
// Everything that reaches outside (programs, network, clock, files) is passed in, so tests can replace it.

const REGION = "us-east-1";
const CLUSTER = "rainy-day";
const SERVICE = "rainy-day-api";
const REPOSITORY = "rainy-day-api";
const CONTAINER = "api";
const PORT = 4000;
const GRACE_PERIOD_SECONDS = 30;

// The Terraform folder that exists only while the API is on.
const LOAD_BALANCER_DIR = "infra/load-balancer";
const LOAD_BALANCER = "rainy-day-api";

const POLL_MS = 5_000;
const SERVICE_TIMEOUT_MS = 10 * 60_000;
const ADDRESS_TIMEOUT_MS = 5 * 60_000;
const TERRAFORM_TIMEOUT_MS = 15 * 60_000;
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

function updateService(io, count, loadBalancers, extra = []) {
  const args = ["ecs", "update-service", "--cluster", CLUSTER, "--service", SERVICE, "--desired-count", String(count)];
  aws(io, [...args, "--load-balancers", JSON.stringify(loadBalancers), ...extra]);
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
async function waitFor(io, timeoutMs, check, onTimeout) {
  const deadline = io.now() + timeoutMs;
  for (;;) {
    const result = await check();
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

async function answers(io, url) {
  try {
    const response = await io.fetch(url, { signal: AbortSignal.timeout(5_000) });
    return response.ok;
  } catch {
    // Not reachable yet.
    return false;
  }
}

/** Applies or destroys the load balancer folder. Terraform shows its plan and asks, unless `--yes` was given. */
function terraformLoadBalancer(io, action) {
  const args = [`-chdir=${LOAD_BALANCER_DIR}`, action];
  if (io.yes) args.push("-auto-approve");
  io.run("terraform", args, { interactive: true, timeoutMs: TERRAFORM_TIMEOUT_MS });
}

function loadBalancerArn(io) {
  try {
    const found = aws(io, ["elbv2", "describe-load-balancers", "--names", LOAD_BALANCER]);
    return found.LoadBalancers?.[0]?.LoadBalancerArn;
  } catch (error) {
    if (error.message.includes("LoadBalancerNotFound")) return undefined;
    throw error;
  }
}

function onRecordExists(io, zoneId, host) {
  const args = ["route53", "list-resource-record-sets", "--hosted-zone-id", zoneId];
  const { ResourceRecordSets: records = [] } = aws(io, args);
  return records.some((item) => item.Name === `${host}.` && item.Type === "A" && item.SetIdentifier === "on");
}

function trackedByTerraform(io) {
  try {
    return io.run("terraform", [`-chdir=${LOAD_BALANCER_DIR}`, "state", "list"]).split("\n");
  } catch (error) {
    // Before the first start there is no state.
    if (error.message.includes("No state file was found")) return [];
    throw error;
  }
}

/** Stops when AWS has something that Terraform lost track of, which an interrupted apply can leave behind. */
function refuseUntracked(io, zoneId, host) {
  const tracked = trackedByTerraform(io);
  const lost = [];
  const arn = loadBalancerArn(io);
  if (arn && !tracked.includes("aws_lb.api")) lost.push(`aws_lb.api ${arn}`);
  if (onRecordExists(io, zoneId, host) && !tracked.includes("aws_route53_record.api")) {
    lost.push(`aws_route53_record.api ${zoneId}_${host}_A_on`);
  }
  if (lost.length === 0) return;
  const commands = lost.map((item) => `terraform -chdir=${LOAD_BALANCER_DIR} import ${item}`);
  throw new Error(`AWS has parts that Terraform does not know about. Run this, then try again:\n${commands.join("\n")}`);
}

function checkCertificate(io, arn) {
  const { Certificate: certificate } = aws(io, ["acm", "describe-certificate", "--certificate-arn", arn]);
  if (certificate?.Status === "ISSUED" && Date.parse(certificate.NotAfter) > io.now()) return;
  throw new Error(
    "The HTTPS certificate is not valid. Replace it with " +
      "terraform -chdir=infra apply -replace=aws_acm_certificate.api, then try again.",
  );
}

function isAttached(service, targetGroup) {
  const [attachment, ...others] = service.loadBalancers ?? [];
  return (
    others.length === 0 &&
    attachment?.targetGroupArn === targetGroup &&
    attachment.containerName === CONTAINER &&
    attachment.containerPort === PORT
  );
}

/** Why the newest stopped task ended, such as a failed image download or health check. */
function lastStopReason(io) {
  const stopped = describeTasks(io, listTasks(io, "STOPPED"));
  stopped.sort((a, b) => String(b.stoppedAt ?? "").localeCompare(String(a.stoppedAt ?? "")));
  return stopped[0]?.stoppedReason ?? "";
}

/** Creates the load balancer, starts the API behind it and checks that the released version answers. */
export async function turnOn(io) {
  const expected = terraformOutput(io, "task_definition_arn");
  const targetGroup = terraformOutput(io, "target_group_arn");
  const certificate = terraformOutput(io, "certificate_arn");
  const zoneId = terraformOutput(io, "zone_id");
  const host = terraformOutput(io, "api_host");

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
  checkCertificate(io, certificate);
  refuseUntracked(io, zoneId, host);

  try {
    terraformLoadBalancer(io, "apply");

    const before = describeService(io);
    const ready =
      before.desiredCount === 1 &&
      before.healthCheckGracePeriodSeconds === GRACE_PERIOD_SECONDS &&
      isAttached(before, targetGroup);
    if (!ready) {
      const attachment = { targetGroupArn: targetGroup, containerName: CONTAINER, containerPort: PORT };
      updateService(io, 1, [attachment], ["--health-check-grace-period-seconds", String(GRACE_PERIOD_SECONDS)]);
    }
    io.log("Starting the API. This takes a minute or two.");

    let lastEvent = "";
    await waitFor(
      io,
      SERVICE_TIMEOUT_MS,
      () => {
        const service = describeService(io);
        lastEvent = service.events?.[0]?.message ?? "";
        checkVersion(service);
        if (service.desiredCount !== 1 || !isAttached(service, targetGroup)) {
          throw new Error(`ECS undid the connection to the load balancer. ${lastEvent}`.trim());
        }
        const deployment = primaryDeployment(service);
        if (deployment.rolloutState === "FAILED") throw new Error(`The release failed. ${lastEvent}`.trim());
        if (deployment.rolloutState !== "COMPLETED") return undefined;
        return healthyTask(io, expected);
      },
      () => `The API did not become healthy in time. ${lastEvent} ${lastStopReason(io)}`.trim(),
    );

    const url = `https://${host}/health`;
    await waitFor(
      io,
      ADDRESS_TIMEOUT_MS,
      () => answers(io, url),
      () => `The API is healthy on AWS, but ${url} does not answer.`,
    );
    io.log(`The API is on: ${url}`);
  } catch (error) {
    throw new Error(`${error.message}\nParts of it may be running and costing money. Run pnpm api:off to stop them.`);
  }
}

/** Stops the API, waits until every task has really stopped, then deletes the load balancer. */
export async function turnOff(io) {
  const zoneId = terraformOutput(io, "zone_id");
  const host = terraformOutput(io, "api_host");

  try {
    const seen = new Set([...listTasks(io, "RUNNING"), ...listTasks(io, "STOPPED")]);
    const before = describeService(io);
    if (before.desiredCount !== 0 || (before.loadBalancers ?? []).length > 0) updateService(io, 0, []);
    io.log("Stopping the API.");

    await waitFor(
      io,
      SERVICE_TIMEOUT_MS,
      () => {
        const service = describeService(io);
        // A stopping task leaves the RUNNING list before it has ended.
        for (const arn of [...listTasks(io, "RUNNING"), ...listTasks(io, "STOPPED")]) seen.add(arn);
        const active = describeTasks(io, [...seen]).some((task) => task.lastStatus !== "STOPPED");
        const settled =
          (service.loadBalancers ?? []).length === 0 &&
          (service.deployments ?? []).length === 1 &&
          primaryDeployment(service)?.rolloutState !== "IN_PROGRESS";
        const empty = service.desiredCount === 0 && service.runningCount === 0 && service.pendingCount === 0;
        return !active && settled && empty;
      },
      () => "The API did not stop in time.",
    );

    refuseUntracked(io, zoneId, host);
    terraformLoadBalancer(io, "destroy");
    if (loadBalancerArn(io) || onRecordExists(io, zoneId, host)) {
      throw new Error("The load balancer or its DNS record is still there.");
    }
  } catch (error) {
    throw new Error(`${error.message}\nThe load balancer may still be costing money. Run pnpm api:off again.`);
  }
  io.log("The API is off and the load balancer is gone.");
}
