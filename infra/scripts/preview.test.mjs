import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { makePreview, removePreview, sweepPreviews } from "./preview.mjs";

const SETTINGS = {
  bucket: `rainy-day-web-preview-${"0".repeat(26)}`,
  container: { logConfiguration: { options: { "awslogs-group": "/ecs/made-up" } } },
  family: "rainy-day-api-preview",
  imageStore: "000000000000.dkr.ecr.us-east-1.amazonaws.com/rainy-day-api-preview",
  migrateRoleArn: "migrate-role",
  securityGroupId: "firewall",
  subnetIds: ["private-a"],
};

const COMMIT = "b".repeat(40);
const BUILD = { "index.html": `<meta name="commit" content="${COMMIT}">`, "assets/app-aaa.js": "start()" };
const SITE = "https://pr-25.preview.rainydayplatform.com";

function fakeAccount({ closed = [], stacks = ["pr-25", "pr-2"], outputs = { taskDefinition: "preview:7" }, exitCode = 0, settings = SETTINGS } = {}) {
  const asked = [];
  const run = (program, args, options = {}) => {
    asked.push({ program, args, options });
    const words = [program, ...args].join(" ");
    if (program === "gh") return closed.some((number) => args[1].endsWith(`/pulls/${number}`)) ? "closed" : "open";
    if (program === "git") return args[0] === "status" ? "" : COMMIT;
    if (args[1] === "describe-images") throw new Error("ImageNotFoundException");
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
  const io = {
    ...{ onGitHub: true, run, now: () => 0, sleep: async () => {}, log: () => {} },
    listFiles: () => Object.keys(BUILD),
    readBytes: (path) => Buffer.from(BUILD[path.replace("apps/web/dist/", "")]),
    fetch: async (url) => {
      const file = url.slice(SITE.length + 1) || "index.html";
      return new Response(BUILD[file], { headers: { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" } });
    },
  };
  return { asked, find, io };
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
  // The cost of a preview is counted by its number.
  assert.ok(args.includes("key=PullRequest,value=25"));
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

test("a branch that broke the database command still loses everything that costs money, and the run fails", async () => {
  const { io, find } = fakeAccount({ exitCode: 1 });
  await assert.rejects(removePreview(io, 25), /could not drop the database of pr-25/);
  for (const word of ["destroy", "rm", "batch-delete-image"]) assert.ok(find(word), word);
});

test("nothing is removed with settings that make no sense", async () => {
  for (const wrong of [{ bucket: "another-bucket" }, { family: undefined }, { imageStore: "registry.example/rainy-day-api-preview" }]) {
    const { io, asked } = fakeAccount({ settings: { ...SETTINGS, ...wrong } });
    await assert.rejects(removePreview(io, 25), /not right/);
    await assert.rejects(makePreview(io, 25), /not right/);
    assert.ok(asked.every(({ program, args }) => program === "git" || args.includes("cp")));
  }
});

test("Pulumi always gets its empty passphrase and the folder in the state bucket", async () => {
  const { io, asked } = fakeAccount();
  await removePreview(io, 25);
  for (const { options } of asked.filter(({ program }) => program === "pulumi")) {
    assert.equal(options.env.PULUMI_CONFIG_PASSPHRASE, "");
    assert.match(options.env.PULUMI_BACKEND_URL, /^s3:\/\/[a-z-]+\/pulumi\?region=us-east-1$/);
  }
});

test("a preview is made in order: image, no container, database, one container, web app", async () => {
  const { io, asked } = fakeAccount();
  await makePreview(io, 25);
  const steps = asked.flatMap(({ program, args, options }) => {
    if (program === "docker") return [`docker ${args[0]}`];
    if (program === "pulumi" && args[0] === "up") return [`containers: ${JSON.parse(options.env.PREVIEW_INPUT).containers}`];
    if (args[1] === "run-task") return [JSON.parse(args[args.indexOf("--overrides") + 1]).containerOverrides[0].command.slice(1).join(" ")];
    if (args[1] === "put-object") return [args[args.indexOf("--key") + 1]];
    return [];
  });
  assert.deepEqual(steps, [
    ...["docker build", "docker login", "docker push", "containers: 0"],
    ...["dist/preview-database.js create", "dist/migrate.js", "dist/seed.js", "containers: 1"],
    ...["pr-25/assets/app-aaa.js", "pr-25/index.html"],
  ]);
});

test("a preview starts only its own image, and fills its database as the main user, with the migrate role", async () => {
  const { io, asked } = fakeAccount();
  await makePreview(io, 25);
  const image = `${SETTINGS.imageStore}:pr-25-${COMMIT.slice(0, 12)}`;
  for (const { options } of asked.filter(({ program, args }) => program === "pulumi" && args[0] === "up")) {
    assert.equal(JSON.parse(options.env.PREVIEW_INPUT).image, image);
  }
  const roles = asked.filter(({ args }) => args[1] === "run-task").map(({ args }) => JSON.parse(args[args.indexOf("--overrides") + 1]).taskRoleArn);
  assert.deepEqual(roles, ["migrate-role", "migrate-role", "migrate-role"]);
});

test("the API does not start when its database could not be made", async () => {
  const { io, asked } = fakeAccount({ exitCode: 1 });
  await assert.rejects(makePreview(io, 25), /could not create the database of pr-25/);
  assert.equal(asked.filter(({ program, args }) => program === "pulumi" && args[0] === "up").length, 1);
});

const file = readFileSync(new URL("../../.github/workflows/preview.yml", import.meta.url), "utf8");
const [makeJob, removeJob] = ["make", "remove"].map((name) => new RegExp(`^ {2}${name}:\\n(?: {4}.*\\n|\\n(?= {4}))+`, "m").exec(file)[0]);

test("a preview is made from exactly the commit of the pull request, then its site is tested", () => {
  assert.match(makeJob, /if: github\.event_name == 'pull_request' && github\.event\.action != 'closed' && vars\.STAGING_EXISTS == 'true' && .*head\.repo\.full_name == github\.repository/);
  assert.match(makeJob, /^ {10}ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}$/m);
  // An old job that is started again must not bring back a preview that is gone, or an older commit.
  assert.ok(makeJob.includes('test "$(gh api "repos/$GITHUB_REPOSITORY/pulls/$NUMBER" --jq \'.state + " " + .head.sha\')" = "open $COMMIT"'));
  assert.ok(makeJob.indexOf("gh api") < makeJob.indexOf("configure-aws-credentials"));
  assert.deepEqual(makeJob.match(/run: .*/g), [
    "run: pnpm install --frozen-lockfile",
    "run: |",
    'run: node infra/scripts/cli.mjs preview "$NUMBER"',
    "run: node --test tests/site.test.mjs",
  ]);
  assert.ok(makeJob.indexOf("pnpm install") < makeJob.indexOf("configure-aws-credentials"));
  assert.match(makeJob, /mask-aws-account-id: true/);
  assert.match(makeJob, /persist-credentials: false/);
});

test("the workflow removes with the scripts of main, and takes only the number from the pull request", () => {
  const workflow = file.replace(makeJob, "");
  assert.match(removeJob, /if: github\.event_name == 'pull_request' && github\.event\.action == 'closed' && /);
  assert.match(workflow, /^name: Preview$/m);
  assert.match(workflow, /^ {4}types: \[opened, synchronize, reopened, closed\]$/m);
  // GitHub refuses the other event in a public repository.
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.match(workflow, /^ {10}ref: main$/m);
  assert.deepEqual(removeJob.match(/run: .*/g), [
    'run: test "$(gh api "repos/$GITHUB_REPOSITORY/pulls/$NUMBER" --jq .state)" = closed',
    'run: node infra/scripts/cli.mjs preview-remove "$NUMBER"',
  ]);
  assert.ok(removeJob.indexOf("gh api") < removeJob.indexOf("configure-aws-credentials"));
  assert.match(workflow, /^concurrency:\n {2}group: .+\n {2}cancel-in-progress: false\n {2}queue: max$/m);
  assert.match(workflow, /^ {10}NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}$/m);
  assert.match(workflow, /vars\.STAGING_EXISTS == 'true'/);
  assert.match(workflow, /head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /mask-aws-account-id: true/);
  assert.match(workflow, /persist-credentials: false/);
});

test("a person cannot make a preview that no pull request would remove", async () => {
  const { io, asked } = fakeAccount();
  await assert.rejects(makePreview({ ...io, onGitHub: false }, 25), /Only the workflow/);
  assert.equal(asked.length, 0);
});

test("the daily round removes only the previews of closed pull requests, and goes on after a failure", async () => {
  const { io, asked } = fakeAccount({ stacks: ["pr-25", "pr-2", "pr-7", "other"], closed: [25, 7] });
  const run = (program, args, options) => {
    if (args[0] === "destroy" && args.includes("pr-25")) throw new Error("made up");
    return io.run(program, args, options);
  };
  await assert.rejects(sweepPreviews({ ...io, run }), /^Error: Not removed completely: pr-25\.$/);
  assert.deepEqual(asked.filter(({ args }) => args[0] === "destroy").map(({ args }) => args[2]), ["pr-7"]);
});

test("Pulumi can remove a preview without the compiled program", () => {
  assert.doesNotMatch(readFileSync(new URL("../preview/Pulumi.yaml", import.meta.url), "utf8"), /^main:/m);
});
