import assert from "node:assert/strict";
import { test } from "node:test";
import { fillDatabase, migrateDatabase } from "./run-once.mjs";

const NETWORK = { awsvpcConfiguration: { subnets: ["subnet-made-up"], assignPublicIp: "DISABLED" } };

function fakeCluster({ exitCode = 0, role = "rainy-day-api-staging-task" } = {}) {
  const asked = [];
  let looks = 0;
  const run = (_program, args) => {
    asked.push(args);
    const answers = {
      "describe-services": () => ({ services: [{ taskDefinition: "api:7", networkConfiguration: NETWORK }] }),
      "describe-task-definition": () => ({ taskDefinition: { taskRoleArn: `arn:aws:iam::000000000000:role/${role}` } }),
      "run-task": () => ({ tasks: [{ taskArn: "task-made-up" }] }),
      "describe-tasks": () => {
        looks += 1;
        return { tasks: [looks < 3 ? { lastStatus: "RUNNING" } : { lastStatus: "STOPPED", containers: [{ exitCode }] }] };
      },
    };
    return JSON.stringify(answers[args[1]]());
  };
  const started = () => asked.find((args) => args[1] === "run-task");
  const after = (name) => started()[started().indexOf(name) + 1];
  return { started, after, io: { run, now: () => 0, sleep: async () => {}, log: () => {} } };
}

test("the data comes from a container with the version and the private network of the API", async () => {
  const { io, started, after } = fakeCluster();
  await fillDatabase(io, "staging");
  assert.equal(after("--task-definition"), "api:7");
  assert.ok(started().includes("key=Environment,value=staging"));
  assert.deepEqual(JSON.parse(after("--network-configuration")), NETWORK);
  assert.deepEqual(JSON.parse(after("--overrides")), {
    containerOverrides: [{ name: "api", command: ["node", "dist/seed.js"] }],
    taskRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-staging-migrate",
  });
});

test("the data is filled with the migrate role of its own environment, and never with another environment's version", async () => {
  const { io, after } = fakeCluster({ role: "rainy-day-api-task" });
  await fillDatabase(io, "production");
  assert.equal(JSON.parse(after("--overrides")).taskRoleArn, "arn:aws:iam::000000000000:role/rainy-day-api-migrate");
  const other = fakeCluster({ role: "rainy-day-api-task" });
  await assert.rejects(fillDatabase(other.io, "staging"), /does not have the role/);
  assert.equal(other.started(), undefined);
});

test("every container names its environment, production too, because the release roles read it by that", async () => {
  for (const [name, role] of [["staging", "rainy-day-api-staging-task"], ["production", "rainy-day-api-task"]]) {
    const { io, started } = fakeCluster({ role });
    await migrateDatabase(io, name, "api:8");
    const tags = started().slice(started().indexOf("--tags") + 1, started().indexOf("--tags") + 3);
    assert.deepEqual(tags, ["key=Project,value=rainy-day-insurance-platform", `key=Environment,value=${name}`]);
  }
});

test("a migration runs the given version, with its own role and the private network of the API", async () => {
  const { io, after } = fakeCluster();
  await migrateDatabase(io, "staging", "api:8");
  assert.equal(after("--task-definition"), "api:8");
  assert.deepEqual(JSON.parse(after("--network-configuration")), NETWORK);
  assert.deepEqual(JSON.parse(after("--overrides")), {
    containerOverrides: [{ name: "api", command: ["node", "dist/migrate.js"] }],
    taskRoleArn: "arn:aws:iam::000000000000:role/rainy-day-api-staging-migrate",
  });
});

test("a migration does not start with the role of another environment", async () => {
  const { io, started } = fakeCluster({ role: "rainy-day-api-task" });
  await assert.rejects(migrateDatabase(io, "staging"), /does not have the role/);
  assert.equal(started(), undefined);
});

test("a container that ends badly, or does not say how, is a failure", async () => {
  for (const exitCode of [1, null]) {
    await assert.rejects(fillDatabase(fakeCluster({ exitCode }).io, "staging"), /could not fill the database/);
    await assert.rejects(migrateDatabase(fakeCluster({ exitCode }).io, "staging"), /could not update the tables/);
  }
});
