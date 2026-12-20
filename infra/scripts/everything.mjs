// Builds everything on AWS from nothing, and destroys everything again. Only for a person's computer.
// Both can simply be run again when something failed. What stays is in infra/state.

import { release, stateOfApi } from "./api.mjs";
import { PublicError, REGION, currentCommit, refuseUncommitted, terraformOutput, waitFor } from "./common.mjs";
import { ENVIRONMENTS } from "./environments.mjs";
import { checkNewest, checkPromotion } from "./promotion.mjs";
import { siteChecks } from "./site.mjs";
import { commitOfPage, deployWeb } from "./web.mjs";

const CLUSTER = "rainy-day";
const PROJECT = "rainy-day-insurance-platform";
const NAMES = Object.keys(ENVIRONMENTS);
const TERRAFORM_TIMEOUT_MS = 2 * 60 * 60_000;
const FILL_TIMEOUT_MS = 10 * 60_000;

// What the versions of the API need before they can be registered. The databases come with them.
const BEFORE_THE_VERSIONS = [
  "aws_ecs_task_definition.api",
  "aws_iam_role_policy.execution",
  "aws_iam_role_policy.api",
  "aws_secretsmanager_tag.database",
].map((name) => `-target=${name}`);

function aws(io, args) {
  return JSON.parse(io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]));
}

/** Terraform shows its plan and asks for a yes itself, unless the person gave it before. */
function terraform(io, command, args, yes) {
  const answer = yes ? ["-auto-approve"] : [];
  io.run("terraform", ["-chdir=infra", command, ...answer, ...args], { show: true, ask: true, timeoutMs: TERRAFORM_TIMEOUT_MS });
}

function refuseOnGitHub(io) {
  if (io.onGitHub) throw new PublicError("This works only on a person's computer.");
}

function refuseReleases(io) {
  for (const workflow of ["release-api.yml", "release-web.yml", "rollback-api.yml"]) {
    const runs = JSON.parse(io.run("gh", ["run", "list", "--workflow", workflow, "--limit", "50", "--json", "status"]));
    if (runs.some(({ status }) => status !== "completed")) {
      throw new PublicError("A release or a rollback runs or waits on GitHub. Let it finish or cancel it first.");
    }
  }
}

/** Fills a database with made-up data. It cannot be reached from outside, so a container next to the API does it. */
export async function fillDatabase(io, name) {
  const { service: serviceName } = ENVIRONMENTS[name];
  const { services: [service] = [] } = aws(io, ["ecs", "describe-services", "--cluster", CLUSTER, "--services", serviceName]);
  if (!service?.networkConfiguration) throw new PublicError(`AWS shows no API of ${name}.`);
  const overrides = { containerOverrides: [{ name: "api", command: ["node", "dist/seed.js"] }] };
  const { tasks: [task] = [] } = aws(io, [
    ...["ecs", "run-task", "--cluster", CLUSTER, "--launch-type", "FARGATE", "--task-definition", service.taskDefinition],
    ...["--network-configuration", JSON.stringify(service.networkConfiguration), "--overrides", JSON.stringify(overrides)],
    // The release roles tell the containers of the environments apart by the second one, as for the service.
    ...["--tags", `key=Project,value=${PROJECT}`, ...(name === "production" ? [] : [`key=Environment,value=${name}`])],
  ]);
  if (!task?.taskArn) throw new PublicError(`AWS did not start the container that fills the database of ${name}.`);
  const stopped = await waitFor(
    io,
    FILL_TIMEOUT_MS,
    () => {
      const { tasks: [now] = [] } = aws(io, ["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", task.taskArn]);
      return now?.lastStatus === "STOPPED" ? now : undefined;
    },
    () => `Filling the database of ${name} takes too long. Its log is in CloudWatch.`,
  );
  if (stopped.containers?.[0]?.exitCode !== 0) throw new PublicError(`The database of ${name} was not filled. Its log is in CloudWatch.`);
  io.log(`The database of ${name} holds made-up data.`);
}

/** Whether visitors already get the page of this commit. */
async function hasPage(io, name, commit) {
  try {
    const response = await io.fetch(`${ENVIRONMENTS[name].site}/`, { signal: AbortSignal.timeout(10_000) });
    return response.status === 200 && commitOfPage(await response.text()) === commit;
  } catch {
    return false;
  }
}

const STEPS = { stateOfApi, release, fillDatabase, hasPage, deployWeb, siteChecks };

/** Builds both environments with the newest main, fills their databases and checks both sites. */
export async function buildEverything(io, { yes = false } = {}, steps = STEPS) {
  refuseOnGitHub(io);
  refuseUncommitted(io, "what is built");
  const commit = currentCommit(io);
  checkPromotion(io, commit, { withoutStaging: true });
  checkNewest(io, commit);
  refuseReleases(io);
  const began = io.now();

  const both = ["-var", "staging_enabled=true"];
  terraform(io, "apply", [...BEFORE_THE_VERSIONS, ...both], yes);
  const versions = {};
  const states = Object.fromEntries(NAMES.map((name) => [name, steps.stateOfApi(io, name)]));
  for (const name of NAMES.filter((item) => states[item] !== "working")) {
    versions[name] = await steps.release(io, name, { firstSetup: true, emptyAccount: true });
  }
  // Terraform leaves the version of an existing service alone, so one that never started is made again.
  const again = NAMES.filter((name) => states[name] === "failed").map((name) => `-replace=aws_ecs_service.api["${name}"]`);
  terraform(io, "apply", [...again, ...both, "-var", `api_task_definitions=${JSON.stringify(versions)}`], yes);
  // After a second run, an API that worked before may be older than this commit.
  for (const name of NAMES.filter((item) => states[item] === "working")) await steps.release(io, name, { withoutStaging: name === "production" });

  for (const name of NAMES) {
    const bucket = terraformOutput(io, ENVIRONMENTS[name].bucketOutput);
    io.run("gh", ["variable", "set", "WEB_BUCKET", "--env", name, "--body", bucket]);
    await steps.fillDatabase(io, name);
    if (!(await steps.hasPage(io, name, commit))) await steps.deployWeb(io, name, { withoutStaging: name === "production" });
  }
  for (const name of NAMES) {
    for (const { name: what, run } of steps.siteChecks(name, io, { commit })) {
      await run();
      io.log(`${name}: ${what}`);
    }
  }
  io.log(`Everything runs, after ${minutesSince(io, began)} minutes: ${NAMES.map((name) => ENVIRONMENTS[name].site).join(" and ")}`);
}

const minutesSince = (io, time) => Math.round((io.now() - time) / 60_000);

/** Destroys everything on AWS except what infra/state holds. The data goes too. */
export function destroyEverything(io, { yes = false } = {}) {
  refuseOnGitHub(io);
  refuseReleases(io);
  const began = io.now();
  terraform(io, "destroy", [], yes);
  io.log(`Everything is destroyed, after ${minutesSince(io, began)} minutes. The domain, the images and the Terraform state stay.`);
}
