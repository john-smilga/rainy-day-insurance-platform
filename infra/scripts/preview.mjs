// The environments of pull requests. Pulumi makes and removes their parts on AWS, see infra/preview. Their database,
// files and images are handled here.

import { PublicError, REGION } from "./common.mjs";
import { runContainer } from "./run-once.mjs";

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
  if (!/^rainy-day-web-preview-[0-9a-f]{26}$/.test(settings.bucket ?? "")) throw new PublicError("The settings of the previews are not complete.");
  return settings;
}

/** Changes the database of a preview with a container of its version, as the main user. */
function changeDatabase(io, settings, name, version, action) {
  return runContainer(io, {
    label: name,
    what: `${action} the database`,
    command: ["node", "dist/preview-database.js", action],
    version,
    network: {
      awsvpcConfiguration: { subnets: settings.subnetIds, securityGroups: [settings.securityGroupId], assignPublicIp: "DISABLED" },
    },
    roleArn: settings.migrateRoleArn,
    tags: { Environment: "preview" },
    logs: settings.container.logConfiguration.options["awslogs-group"],
  });
}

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

/** Removes everything of one preview. It can run again when something failed, also for one that never was complete. */
export async function removePreview(io, number) {
  const name = `pr-${number}`;
  const settings = readSettings(io);
  if (listStacks(io).includes(name)) {
    // The database is made only after Pulumi has named a version.
    const { taskDefinition } = JSON.parse(pulumi(io, ["stack", "output", "--json", "--stack", name]));
    if (taskDefinition) await changeDatabase(io, settings, name, taskDefinition, "drop");
    destroyStack(io, name, { yes: true });
  }
  aws(io, ["s3", "rm", `s3://${settings.bucket}/${name}/`, "--recursive", "--quiet"], { timeoutMs: FILES_TIMEOUT_MS });
  removeImages(io, settings.family, name);
  io.log(`Nothing is left of the preview ${name}.`);
}
