// The command that builds the API's image and uploads it. Terraform releases it.
// Everything that reaches outside (programs, files) is passed in, so tests can replace it.

import { REGION, refuseUncommitted, terraformOutput } from "./common.mjs";

const CLUSTER = "rainy-day";
const SERVICE = "rainy-day-api";
const REPOSITORY = "rainy-day-api";
const TRANSFER_TIMEOUT_MS = 15 * 60_000;

function aws(io, args) {
  const out = io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]);
  return out ? JSON.parse(out) : {};
}

/** The ECS service, or nothing before the first release. Any other answer is an error. */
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
  throw new Error(`AWS gave an unexpected answer about the service ${SERVICE}: ${JSON.stringify(failures)}`);
}

function healthyTask(io, taskDefinition) {
  const args = ["ecs", "list-tasks", "--cluster", CLUSTER, "--service-name", SERVICE, "--desired-status", "RUNNING"];
  const { taskArns: arns = [] } = aws(io, args);
  if (arns.length === 0) return undefined;
  const { tasks = [] } = aws(io, ["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", ...arns]);
  return tasks.find(
    (task) =>
      task.taskDefinitionArn === taskDefinition && task.lastStatus === "RUNNING" && task.healthStatus === "HEALTHY",
  );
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

/** The released version, and whether a healthy task proves that it works. */
function releasedVersion(io) {
  const deployment = (describeService(io)?.deployments ?? []).find((item) => item.status === "PRIMARY");
  if (deployment?.rolloutState !== "COMPLETED") return undefined;
  const { taskDefinition } = deployment;
  return { tag: imageTagOf(io, taskDefinition), proven: healthyTask(io, taskDefinition) !== undefined };
}

/** Builds the image of the current commit, uploads it and hands its tag to Terraform. */
export async function push(io) {
  refuseUncommitted(io, "the image");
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
