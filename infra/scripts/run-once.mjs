// Runs one command in a container next to the API and waits for its end. The databases cannot be reached from
// outside, so this is how their tables are made and filled. The container is the API's own image.

import { PublicError, REGION, waitFor } from "./common.mjs";
import { ENVIRONMENTS, namesOf } from "./environments.mjs";

const CLUSTER = "rainy-day";
const PROJECT = "rainy-day-insurance-platform";
// Longer than either command may take, so nothing still runs when the wait ends.
const TIMEOUT_MS = 10 * 60_000;

function aws(io, args) {
  return JSON.parse(io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]));
}

/** Starts one container and waits for its end. `label` names the environment in messages, `logs` is where it writes. */
export async function runContainer(io, { label, what, command, version, network, roleArn, tags, logs }) {
  const overrides = { containerOverrides: [{ name: "api", command }], ...(roleArn ? { taskRoleArn: roleArn } : {}) };
  const { tasks: [task] = [] } = aws(io, [
    ...["ecs", "run-task", "--cluster", CLUSTER, "--launch-type", "FARGATE", "--task-definition", version],
    ...["--network-configuration", JSON.stringify(network), "--overrides", JSON.stringify(overrides)],
    ...["--tags", `key=Project,value=${PROJECT}`, ...Object.entries(tags).map(([key, value]) => `key=${key},value=${value}`)],
  ]);
  if (!task?.taskArn) throw new PublicError(`AWS did not start the container that should ${what} of ${label}.`);
  const stopped = await waitFor(
    io,
    TIMEOUT_MS,
    () => {
      const { tasks: [now] = [] } = aws(io, ["ecs", "describe-tasks", "--cluster", CLUSTER, "--tasks", task.taskArn]);
      return now?.lastStatus === "STOPPED" ? now : undefined;
    },
    () => `It takes too long to ${what} of ${label}. The log is in CloudWatch, ${logs}.`,
  );
  if (stopped.containers?.[0]?.exitCode !== 0) {
    throw new PublicError(`The container could not ${what} of ${label}. The log is in CloudWatch, ${logs}.`);
  }
}

/** Starts exactly the given version, or the one the service has. Only the network comes from the service. */
async function runOnce(io, name, { what, command, taskDefinition, roleArn }) {
  const { service: serviceName } = ENVIRONMENTS[name];
  const { services: [service] = [] } = aws(io, ["ecs", "describe-services", "--cluster", CLUSTER, "--services", serviceName]);
  if (!service?.networkConfiguration) throw new PublicError(`AWS shows no API of ${name}.`);
  const version = taskDefinition ?? service.taskDefinition;
  await runContainer(io, {
    ...{ label: name, what, command, version, network: service.networkConfiguration, roleArn: roleArn?.(version) },
    // The release roles tell the containers of the environments apart by it, as for the service.
    tags: { Environment: name },
    logs: `/ecs/${serviceName}`,
  });
}

/**
 * The role for the main user of the database: the migrate role of the same environment and account, for a version that
 * has the role of that environment's API. Any other version is refused.
 */
function migrateRole(io, name) {
  const { taskRole, migrateRole: role } = namesOf(ENVIRONMENTS[name]);
  return (version) => {
    const { taskDefinition: definition } = aws(io, ["ecs", "describe-task-definition", "--task-definition", version]);
    const current = definition?.taskRoleArn ?? "";
    if (!current.endsWith(`:role/${taskRole}`)) throw new PublicError(`The version for ${name} does not have the role of the API.`);
    // In the same account as the role of the API.
    return `${current.slice(0, -taskRole.length)}${role}`;
  };
}

/** Runs the missing migrations with the image of this version, or of the one the service has. */
export async function migrateDatabase(io, name, taskDefinition) {
  await runOnce(io, name, { what: "update the tables", command: ["node", "dist/migrate.js"], taskDefinition, roleArn: migrateRole(io, name) });
  io.log(`The tables of ${name} are up to date.`);
}

/** Replaces the data with made-up data, as the main user, who alone may empty the tables and the history. */
export async function fillDatabase(io, name) {
  await runOnce(io, name, { what: "fill the database", command: ["node", "dist/seed.js"], roleArn: migrateRole(io, name) });
  io.log(`The database of ${name} holds made-up data.`);
}
