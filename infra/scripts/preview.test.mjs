import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { removePreview } from "./preview.mjs";

const SETTINGS = {
  bucket: `rainy-day-web-preview-${"0".repeat(26)}`,
  container: { logConfiguration: { options: { "awslogs-group": "/ecs/made-up" } } },
  family: "rainy-day-api-preview",
  migrateRoleArn: "migrate-role",
  securityGroupId: "firewall",
  subnetIds: ["private-a"],
};

function fakeAccount({ stacks = ["pr-25", "pr-2"], outputs = { taskDefinition: "preview:7" }, exitCode = 0, settings = SETTINGS } = {}) {
  const asked = [];
  const run = (program, args, options = {}) => {
    asked.push({ program, args, options });
    const words = [program, ...args].join(" ");
    if (words.startsWith("aws s3 cp")) return JSON.stringify(settings);
    if (words.startsWith("pulumi stack ls")) return JSON.stringify(stacks.map((name) => ({ name })));
    if (words.startsWith("pulumi stack output")) return JSON.stringify(outputs);
    if (args[1] === "run-task") return JSON.stringify({ tasks: [{ taskArn: "task" }] });
    if (args[1] === "describe-tasks") return JSON.stringify({ tasks: [{ lastStatus: "STOPPED", containers: [{ exitCode }] }] });
    if (args[1] === "list-images") return JSON.stringify({ imageIds: ["pr-25-a", "pr-2-b", "pr-251-c", "pr-25-d"].map((imageTag) => ({ imageTag })) });
    if (args[1] === "batch-delete-image") return JSON.stringify({ failures: [] });
    return "";
  };
  const find = (word) => asked.find(({ args }) => args.includes(word));
  return { asked, find, io: { run, now: () => 0, sleep: async () => {}, log: () => {} } };
}

test("a preview goes in order: database, parts on AWS, files, images", async () => {
  const { io, asked, find } = fakeAccount();
  await removePreview(io, 25);
  const order = ["run-task", "destroy", "rm", "batch-delete-image"].map((word) => asked.indexOf(find(word)));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((at) => at >= 0));

  const { args } = find("run-task");
  const after = (name) => args[args.indexOf(name) + 1];
  assert.equal(after("--task-definition"), "preview:7");
  assert.ok(args.includes("key=Environment,value=preview"));
  assert.deepEqual(JSON.parse(after("--overrides")), {
    containerOverrides: [{ name: "api", command: ["node", "dist/preview-database.js", "drop"] }],
    taskRoleArn: "migrate-role",
  });
  assert.equal(JSON.parse(after("--network-configuration")).awsvpcConfiguration.assignPublicIp, "DISABLED");
});

test("only this preview is touched, not one whose number begins the same", async () => {
  const { io, find } = fakeAccount();
  await removePreview(io, 25);
  assert.ok(find("destroy").args.includes("pr-25"));
  assert.ok(find("rm").args.includes(`s3://${SETTINGS.bucket}/pr-25/`));
  assert.deepEqual(find("batch-delete-image").args.filter((word) => word.startsWith("imageTag=")), ["imageTag=pr-25-a", "imageTag=pr-25-d"]);
});

test("one that was never complete has no database, and one that is gone has no parts", async () => {
  const unfinished = fakeAccount({ outputs: {} });
  await removePreview(unfinished.io, 25);
  assert.equal(unfinished.find("run-task"), undefined);
  assert.ok(unfinished.find("destroy"));

  const gone = fakeAccount({ stacks: [] });
  await removePreview(gone.io, 25);
  assert.equal(gone.find("destroy"), undefined);
  assert.ok(gone.find("rm"));
});

test("the parts stay when the database could not be dropped, so a second run can do it", async () => {
  const { io, find } = fakeAccount({ exitCode: 1 });
  await assert.rejects(removePreview(io, 25), /could not drop the database of pr-25/);
  assert.equal(find("destroy"), undefined);
});

test("nothing is removed with settings that make no sense", async () => {
  const { io, asked } = fakeAccount({ settings: { ...SETTINGS, bucket: "another-bucket" } });
  await assert.rejects(removePreview(io, 25), /not complete/);
  assert.equal(asked.length, 1);
});

test("Pulumi always gets its empty passphrase and the folder in the state bucket", async () => {
  const { io, asked } = fakeAccount();
  await removePreview(io, 25);
  for (const { options } of asked.filter(({ program }) => program === "pulumi")) {
    assert.equal(options.env.PULUMI_CONFIG_PASSPHRASE, "");
    assert.match(options.env.PULUMI_BACKEND_URL, /^s3:\/\/[a-z-]+\/pulumi\?region=us-east-1$/);
  }
});

test("the workflow removes with the code of main, and takes only the number from the pull request", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/preview.yml", import.meta.url), "utf8");
  assert.match(workflow, /^name: Preview$/m);
  assert.match(workflow, /^ {2}pull_request_target:\n {4}types: \[closed\]$/m);
  assert.match(workflow, /^ {10}ref: main$/m);
  assert.deepEqual(workflow.match(/run: .*/g), ['run: node infra/scripts/cli.mjs preview-remove "$NUMBER"']);
  assert.match(workflow, /^ {10}NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}$/m);
  assert.match(workflow, /vars\.STAGING_EXISTS == 'true'/);
  assert.match(workflow, /head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /mask-aws-account-id: true/);
  assert.match(workflow, /persist-credentials: false/);
});
