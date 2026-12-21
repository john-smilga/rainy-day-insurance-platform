// The environments of pull requests. Pulumi makes and removes their parts on AWS, see infra/preview. Their database,
// files and images are handled here.

import { uploadImage } from "./api.mjs";
import { PublicError, REGION, currentCommit, refuseUncommitted } from "./common.mjs";
import { previewOf } from "./environments.mjs";
import { runContainer } from "./run-once.mjs";
import { deployPreviewWeb } from "./web.mjs";

const STATE_BUCKET = "rainy-day-insurance-platform-terraform-state";
const FOLDER = "infra/preview";
const PULUMI_TIMEOUT_MS = 15 * 60_000;
const FILES_TIMEOUT_MS = 5 * 60_000;

const PULUMI_ENV = {
  PULUMI_BACKEND_URL: `s3://${STATE_BUCKET}/pulumi?region=${REGION}`,
  // Nothing in the state is secret. Pulumi still wants to be told, and empty is not the same as missing.
  PULUMI_CONFIG_PASSPHRASE: "",
  PULUMI_SKIP_UPDATE_CHECK: "true",
};

const pulumi = (io, args, options = {}) =>
  io.run("pulumi", [...args, "-C", FOLDER], { timeoutMs: PULUMI_TIMEOUT_MS, ...options, env: { ...PULUMI_ENV, ...options.env } });

const aws = (io, args, options) => io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"], options);

const listStacks = (io) => JSON.parse(pulumi(io, ["stack", "ls", "--json"])).map(({ name }) => name);

/** Where staging is, written down by infra/previews.tf. */
function readSettings(io) {
  const settings = JSON.parse(io.run("aws", ["s3", "cp", `s3://${STATE_BUCKET}/previews/settings.json`, "-", "--region", REGION]));
  // The sign-in to AWS goes to the image store, so it may be no other address.
  const isRight =
    /^rainy-day-web-preview-[0-9a-f]{26}$/.test(settings.bucket ?? "") &&
    settings.family === "rainy-day-api-preview" &&
    /^[0-9]{12}\.dkr\.ecr\.us-east-1\.amazonaws\.com\/rainy-day-api-preview$/.test(settings.imageStore ?? "");
  if (!isRight) throw new PublicError("The settings of the previews are not right.");
  return settings;
}

/** Runs a command in a container of the version of a preview. Only the main user may change databases and tables. */
function runCommand(io, settings, { name, version, what, command, asMainUser = false }) {
  return runContainer(io, {
    label: name,
    what,
    command: ["node", ...command],
    version,
    network: {
      awsvpcConfiguration: { subnets: settings.subnetIds, securityGroups: [settings.securityGroupId], assignPublicIp: "DISABLED" },
    },
    ...(asMainUser ? { roleArn: settings.migrateRoleArn } : {}),
    // The cost of a preview is counted by its number.
    tags: { Environment: "preview", PullRequest: name.replace("pr-", "") },
    logs: settings.container.logConfiguration.options["awslogs-group"],
  });
}

const changeDatabase = (io, settings, name, version, action) =>
  runCommand(io, settings, {
    ...{ name, version, what: `${action} the database`, command: ["dist/preview-database.js", action], asMainUser: true },
  });

const versionOf = (io, name) => JSON.parse(pulumi(io, ["stack", "output", "--json", "--stack", name])).taskDefinition;

function destroyStack(io, name, { yes }) {
  // Without a yes, Pulumi shows what it will remove and asks.
  const answer = yes ? ["--yes", "--skip-preview", "--non-interactive"] : [];
  pulumi(io, ["destroy", "--stack", name, "--remove", ...answer], { show: true, ask: !yes });
}

/** Removes the parts of every preview from AWS, without their databases, files and images. */
export function destroyStacks(io, { yes = false } = {}) {
  for (const name of listStacks(io)) {
    destroyStack(io, name, { yes });
    io.log(`The preview ${name} is removed.`);
  }
}

function removeImages(io, repository, name) {
  const { imageIds = [] } = JSON.parse(aws(io, ["ecr", "list-images", "--repository-name", repository, "--filter", "tagStatus=TAGGED"]));
  const tags = imageIds.map(({ imageTag }) => imageTag).filter((tag) => tag.startsWith(`${name}-`));
  // AWS takes at most 100 at once.
  for (let at = 0; at < tags.length; at += 100) {
    const ids = tags.slice(at, at + 100).map((tag) => `imageTag=${tag}`);
    const { failures = [] } = JSON.parse(aws(io, ["ecr", "batch-delete-image", "--repository-name", repository, "--image-ids", ...ids]));
    if (failures.length > 0) throw new PublicError(`Not every image of ${name} could be removed.`);
  }
}

/** Makes the environment of a pull request, or brings it to the commit that is checked out. The data is new each time. */
export async function makePreview(io, number) {
  // Only the workflow knows that the pull request is open, so that closing it will remove the preview again.
  if (!io.onGitHub) throw new PublicError("Only the workflow on GitHub makes a preview. Open a pull request.");
  const { name, site } = previewOf(number);
  refuseUncommitted(io, "the preview");
  const commit = currentCommit(io);
  const settings = readSettings(io);
  const tag = `${name}-${commit.slice(0, 12)}`;
  uploadImage(io, settings.family, settings.imageStore, tag);

  io.run("pnpm", ["--filter", "@rainy-day/preview", "build"], { show: true, timeoutMs: FILES_TIMEOUT_MS });
  pulumi(io, ["stack", "select", name, "--create", "--non-interactive"]);
  const update = (containers) => {
    const input = { number, image: `${settings.imageStore}:${tag}`, containers, settings };
    const args = ["up", "--stack", name, "--yes", "--skip-preview", "--non-interactive"];
    pulumi(io, args, { show: true, env: { PREVIEW_INPUT: JSON.stringify(input) } });
  };
  // No API runs while its database is made, so nobody sees it half finished.
  update(0);
  const version = versionOf(io, name);
  if (!version) throw new PublicError(`Pulumi did not name the version of ${name}.`);
  await changeDatabase(io, settings, name, version, "create");
  await runCommand(io, settings, { name, version, what: "update the tables", command: ["dist/migrate.js"], asMainUser: true });
  await runCommand(io, settings, { name, version, what: "fill the database", command: ["dist/seed.js"], asMainUser: true });
  io.log(`The database of ${name} holds made-up data.`);
  update(1);
  io.log(`The API of ${name} runs.`);

  await deployPreviewWeb(io, name, settings.bucket, commit);
  io.log(`The preview is ready: ${site}`);
}

/** Removes everything of one preview. It can run again when something failed, also for one that never was complete. */
export async function removePreview(io, number) {
  const name = `pr-${number}`;
  const settings = readSettings(io);
  let problem;
  if (listStacks(io).includes(name)) {
    // The database is made only after Pulumi has named a version.
    const version = versionOf(io, name);
    try {
      if (version) await changeDatabase(io, settings, name, version, "drop");
    } catch (error) {
      // The command comes from the branch, which may have broken it. What costs money goes all the same.
      problem = error;
    }
    destroyStack(io, name, { yes: true });
  }
  aws(io, ["s3", "rm", `s3://${settings.bucket}/${name}/`, "--recursive", "--quiet"], { timeoutMs: FILES_TIMEOUT_MS });
  removeImages(io, settings.family, name);
  if (problem) {
    io.log(`Only the database of ${name} is left. It goes with the server of staging.`);
    throw problem;
  }
  io.log(`Nothing is left of the preview ${name}.`);
}

/** Removes the previews whose pull request is closed. One that fails does not keep the others. */
export async function sweepPreviews(io) {
  const failed = [];
  for (const name of listStacks(io)) {
    const number = Number(/^pr-([1-9][0-9]{0,4})$/.exec(name)?.[1]);
    if (!number) continue;
    try {
      if (io.run("gh", ["api", `repos/{owner}/{repo}/pulls/${number}`, "--jq", ".state"]) === "closed") await removePreview(io, number);
    } catch {
      failed.push(name);
    }
  }
  if (failed.length > 0) throw new PublicError(`Not removed completely: ${failed.join(", ")}.`);
}
