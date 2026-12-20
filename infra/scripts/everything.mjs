// Builds everything on AWS from nothing, and destroys everything again. Only for a person's computer.
// Both can simply be run again when something failed. What stays is in infra/state.

import { release, stateOfApi } from "./api.mjs";
import { PublicError, currentCommit, refuseUncommitted, terraformOutput } from "./common.mjs";
import { ENVIRONMENTS } from "./environments.mjs";
import { destroyStacks } from "./preview.mjs";
import { checkNewest, checkPromotion } from "./promotion.mjs";
import { fillDatabase, migrateDatabase } from "./run-once.mjs";
import { siteChecks } from "./site.mjs";
import { commitOfPage, deployWeb } from "./web.mjs";

const NAMES = Object.keys(ENVIRONMENTS);
const TERRAFORM_TIMEOUT_MS = 2 * 60 * 60_000;

// What the versions of the API need before they can be registered. The databases come with them.
const BEFORE_THE_VERSIONS = [
  "aws_ecs_task_definition.api",
  "aws_iam_role_policy.execution",
  "aws_iam_role_policy.api",
  "aws_secretsmanager_tag.database",
].map((name) => `-target=${name}`);

/** Terraform shows its plan and asks for a yes itself, unless the person gave it before. */
function terraform(io, command, args, yes) {
  const answer = yes ? ["-auto-approve"] : [];
  io.run("terraform", ["-chdir=infra", command, ...answer, ...args], { show: true, ask: true, timeoutMs: TERRAFORM_TIMEOUT_MS });
}

function refuseOnGitHub(io) {
  if (io.onGitHub) throw new PublicError("This works only on a person's computer.");
}

function refuseReleases(io) {
  for (const workflow of ["release-api.yml", "release-web.yml", "rollback-api.yml", "preview.yml"]) {
    const runs = JSON.parse(io.run("gh", ["run", "list", "--workflow", workflow, "--limit", "50", "--json", "status"]));
    if (runs.some(({ status }) => status !== "completed")) {
      throw new PublicError("A release, a rollback or the job of a preview runs or waits on GitHub. Let it finish or cancel it first.");
    }
  }
}

/** The jobs of the previews ask GitHub for this, because without staging they cannot even sign in to AWS. */
function tellGitHub(io, stagingExists) {
  io.run("gh", ["variable", "set", "STAGING_EXISTS", "--body", String(stagingExists)]);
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

const STEPS = { stateOfApi, release, migrateDatabase, fillDatabase, hasPage, deployWeb, siteChecks };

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
    // The API already runs. Until now it only could not reach its database.
    await steps.migrateDatabase(io, name);
    await steps.fillDatabase(io, name);
    if (!(await steps.hasPage(io, name, commit))) await steps.deployWeb(io, name, { withoutStaging: name === "production" });
  }
  for (const name of NAMES) {
    for (const { name: what, run } of steps.siteChecks(name, io, { commit, signIn: true })) {
      await run();
      io.log(`${name}: ${what}`);
    }
  }
  tellGitHub(io, true);
  io.log(`Everything runs, after ${minutesSince(io, began)} minutes: ${NAMES.map((name) => ENVIRONMENTS[name].site).join(" and ")}`);
}

const minutesSince = (io, time) => Math.round((io.now() - time) / 60_000);

/** Destroys everything on AWS except what infra/state holds. The data goes too. */
export function destroyEverything(io, { yes = false } = {}) {
  refuseOnGitHub(io);
  refuseReleases(io);
  const began = io.now();
  tellGitHub(io, false);
  // Their databases and files go with the server and the bucket.
  try {
    destroyStacks(io, { yes });
  } catch (error) {
    // Staging still runs, so closing a pull request must go on removing its preview.
    tellGitHub(io, true);
    throw error;
  }
  terraform(io, "destroy", [], yes);
  io.log(`Everything is destroyed, after ${minutesSince(io, began)} minutes. The domain, the images and the Terraform state stay.`);
}
