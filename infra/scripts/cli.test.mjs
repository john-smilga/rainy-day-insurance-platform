import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLI = fileURLToPath(new URL("./cli.mjs", import.meta.url));

// Made-up values that stand for what must never reach a public log.
const PRIVATE = ["000011112222", "made-up-password", "https://signed.example.com/?X-Amz-Signature=abc", "/home/someone/secret", "database.example.com", "made-up-secret-name"];
const NOISE = PRIVATE.join(" ");
const ARN = "arn:aws:ecs:us-east-1:000011112222";
const REPO = "000011112222.dkr.ecr.us-east-1.amazonaws.com/rainy-day-api";

const IMAGES = { 4: "cccccccccccc", 5: "aaaaaaaaaaaa", 6: "bbbbbbbbbbbb" };
const NEW_COMMIT = IMAGES[6].padEnd(40, "0");
const OLD_COMMIT = IMAGES[5].padEnd(40, "0");
const PAGE = `<meta name="commit" content="${NEW_COMMIT}"><p>new</p>`;

/** Runs inside the stand-in for the AWS program. The state file says which version runs. */
function fakeAws({ args, arn, repo, images, state, save, write }) {
  const after = (flag) => args[args.indexOf(flag) + 1];
  // Both environments look the same here, apart from their names.
  const service = args.some((word) => word.startsWith("rainy-day-api-staging")) || state.staging ? "rainy-day-api-staging" : "rainy-day-api";
  const name = (number) => `${arn}:task-definition/${service}:${number}`;
  const deployments = [{ id: `d-${state.running}`, status: "PRIMARY", taskDefinition: name(state.running), rolloutState: "COMPLETED" }];
  const worked = state.worked.map((number) => ({
    serviceDeploymentArn: `d-${number}`,
    createdAt: new Date(number * 1000).toISOString(),
    targetServiceRevision: { arn: `r-${number}`, runningTaskCount: 1 },
  }));
  switch (args[1]) {
    case "describe-services":
      return { services: [{ status: "ACTIVE", taskDefinition: name(state.running), networkConfiguration: {}, deployments }] };
    case "describe-repositories":
      return { repositories: [{ repositoryUri: repo }] };
    case "describe-images": {
      const tag = after("--image-ids").slice("imageTag=".length);
      return state.images.includes(tag) ? { imageDetails: [{ imageTags: [tag] }] } : undefined;
    }
    case "describe-task-definition": {
      const asked = after("--task-definition");
      const number = asked.split(":").at(-1);
      const owner = asked.includes("rainy-day-api-staging") ? "rainy-day-api-staging" : "rainy-day-api";
      const family = number in images ? owner : `${owner}-template`;
      return {
        taskDefinition: {
          family,
          revision: 3,
          status: "ACTIVE",
          executionRoleArn: `arn:aws:iam::000011112222:role/${owner}-execution`,
          taskRoleArn: `arn:aws:iam::000011112222:role/${owner}-task`,
          containerDefinitions: [
            {
              name: "api",
              image: `${repo}:${images[number] ?? "set-by-release"}`,
              environment: [
                { name: "DATABASE_HOST", value: "database.example.com" },
                { name: "DATABASE_SECRET_ARN", value: "made-up-secret-name" },
              ],
            },
          ],
        },
        tags: [{ key: "Project", value: "rainy-day-insurance-platform" }],
      };
    }
    case "register-task-definition":
      return { taskDefinition: { taskDefinitionArn: name(6) } };
    case "update-service":
      save({ ...state, running: Number(after("--task-definition").split(":").at(-1)) });
      return {
        service: { deployments: [{ ...deployments[0], id: `d-${after("--task-definition").split(":").at(-1)}`, taskDefinition: after("--task-definition") }] },
      };
    case "list-service-deployments":
      return { serviceDeployments: worked };
    case "describe-service-deployments":
      return { serviceDeployments: worked };
    case "describe-service-revisions":
      return { serviceRevisions: state.worked.map((number) => ({ serviceRevisionArn: `r-${number}`, taskDefinition: name(number) })) };
    case "list-tasks":
      return { taskArns: ["task"] };
    case "run-task":
      return { tasks: [{ taskArn: "migration" }] };
    case "describe-tasks":
      if (after("--tasks") === "migration") return { tasks: [{ lastStatus: "STOPPED", containers: [{ exitCode: 0 }] }] };
      return {
        tasks: [
          {
            taskDefinitionArn: name(state.running),
            lastStatus: "RUNNING",
            healthStatus: "HEALTHY",
            containers: [{ name: "api", image: `${repo}:${images[state.running]}`, healthStatus: "HEALTHY" }],
          },
        ],
      };
    case "put-object":
      return { IfMatch: "" };
    case "get-object":
      write(args[6], state.page);
      return { ETag: "made-up-secret-name" };
    default:
      return {};
  }
}

let folder;

/** Puts a stand-in for a program first on the path. */
function standIn(program, lines) {
  writeFileSync(join(folder, program), [`#!${process.execPath}`, "const args = process.argv.slice(2);", ...lines].join("\n"), {
    mode: 0o755,
  });
}

before(() => {
  folder = mkdtempSync(join(tmpdir(), "release-cli-"));
  standIn("git", [
    `if (args[0] === "rev-parse") console.log(args.includes("--abbrev-ref") ? "main" : ${JSON.stringify(NEW_COMMIT)});`,
    'if (args[0] === "merge-base" && process.env.FAILING === "merge-base") process.exitCode = 1;',
  ]);
  standIn("docker", [
    `console.log(${JSON.stringify(NOISE)}); console.error(${JSON.stringify(NOISE)});`,
    "if (args[0] === process.env.FAILING) process.exitCode = 1;",
  ]);
  standIn("aws", [
    `const fail = (code) => { console.error("\\nAn error occurred (" + code + ") when calling: " + ${JSON.stringify(NOISE)}); process.exit(254); };`,
    'if (args[1] === process.env.FAILING) fail("AccessDeniedException");',
    'if (args[1] === "get-login-password") { console.log("made-up-password"); process.exit(0); }',
    'const { readFileSync, writeFileSync } = require("node:fs");',
    'const file = __dirname + "/state.json";',
    fakeAws.toString(),
    "const answer = fakeAws({",
    `  args, arn: ${JSON.stringify(ARN)}, repo: ${JSON.stringify(REPO)}, images: ${JSON.stringify(IMAGES)},`,
    '  state: JSON.parse(readFileSync(file, "utf8")), save: (state) => writeFileSync(file, JSON.stringify(state)), write: writeFileSync,',
    "});",
    'if (!answer) fail("ImageNotFoundException");',
    `console.error(${JSON.stringify(NOISE)});`,
    "console.log(JSON.stringify(answer));",
  ]);
  standIn("pnpm", [
    `console.log(${JSON.stringify(NOISE)}); console.error(${JSON.stringify(NOISE)});`,
    'if (process.env.FAILING === "pnpm") process.exitCode = 1;',
  ]);
  mkdirSync(join(folder, "apps/web/dist/assets"), { recursive: true });
  writeFileSync(join(folder, "apps/web/dist/index.html"), PAGE);
  writeFileSync(join(folder, "apps/web/dist/assets/index-aaa.js"), "start()");
  // Stands in for the public site, so the test never uses the network.
  writeFileSync(
    join(folder, "fetch.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      "globalThis.fetch = async (url) => {",
      "  const path = new URL(url).pathname;",
      '  if (path === "/health") return new Response(JSON.stringify({ status: "ok", service: "api" }));',
      '  const type = path.endsWith(".js") ? "text/javascript" : "text/html";',
      '  const body = readFileSync("apps/web/dist" + (path === "/" ? "/index.html" : path), "utf8");',
      '  return new Response(body, { headers: { "content-type": type } });',
      "};",
    ].join("\n"),
  );
});

after(() => rmSync(folder, { recursive: true, force: true }));

/** What the staging job passes on to the production job. */
const HANDED_OVER = { GITHUB_RUN_ATTEMPT: "1", STAGING_COMMIT: NEW_COMMIT, STAGING_ATTEMPT: "1", STAGING_TEMPLATE: "3" };
const BUCKETS = { staging: `rainy-day-web-staging-${"0".repeat(26)}`, production: `rainy-day-insurance-platform-web-${"0".repeat(26)}` };

/** Runs the real command. Every run starts from its own state, with version 5 live after 4. */
function cli(args, env = {}, startState = {}) {
  // On production the new image is there already, because staging uploaded it.
  const staging = args[1] === "staging";
  const images = [IMAGES[4], IMAGES[5], ...(staging ? [] : [IMAGES[6]])];
  const page = `<meta name="commit" content="${OLD_COMMIT}">`;
  const state = { running: 5, worked: [4, 5], images, staging, page, ...startState };
  writeFileSync(join(folder, "output"), "");
  writeFileSync(join(folder, "state.json"), JSON.stringify(state));
  const rest = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GITHUB_")));
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: "utf8",
    env: { ...rest, ...HANDED_OVER, GITHUB_OUTPUT: join(folder, "output"), PATH: `${folder}${delimiter}${process.env.PATH}`, ...env },
  });
  return { status: result.status, text: result.stdout + result.stderr };
}

for (const [failing, message] of [
  ["build", /docker build failed\./],
  ["push", /docker push failed\./],
  ["register-task-definition", /aws ecs register-task-definition failed \(AccessDeniedException\)\./],
  ["update-service", /aws ecs update-service failed \(AccessDeniedException\)\./],
]) {
  test(`on GitHub a failed ${failing} is named without anything private`, () => {
    const { status, text } = cli(["release", "staging"], { GITHUB_ACTIONS: "true", FAILING: failing });
    assert.equal(status, 1);
    assert.match(text, message);
    for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
  });
}

for (const [environment, version] of [["staging", "rainy-day-api-staging:6"], ["production", "rainy-day-api:6"]]) {
  test(`on GitHub a whole release to ${environment} prints nothing private`, () => {
    const { status, text } = cli(["release", environment], onGitHub());
    assert.equal(status, 0, text);
    assert.match(text, new RegExp(`The API is live on ${environment}: ${version} with image bbbbbbbbbbbb`));
    for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
    const passedOn = readFileSync(join(folder, "output"), "utf8");
    assert.equal(passedOn, environment === "staging" ? `commit=${NEW_COMMIT}\ntemplate=3\nattempt=1\n` : "");
  });
}

for (const [name, env, message] of [
  ["another commit than staging", { STAGING_COMMIT: OLD_COMMIT }, /not the commit that staging tested/],
  ["nothing from staging", { STAGING_COMMIT: "", STAGING_ATTEMPT: "", STAGING_TEMPLATE: "" }, /not the commit that staging tested/],
  ["a retry", { GITHUB_RUN_ATTEMPT: "2" }, /Start a new run/],
  ["an older commit", { FAILING: "merge-base" }, /does not contain the live commit/],
]) {
  test(`production refuses ${name} and prints nothing private`, () => {
    for (const command of ["release", "web"]) {
      const { status, text } = cli([command, "production"], onGitHub({ WEB_BUCKET: BUCKETS.production, ...env }));
      assert.equal(status, 1);
      assert.match(text, message);
      assert.equal(runningVersion(), 5);
      for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
    }
  });
}

const onGitHub = (env = {}) => ({
  GITHUB_ACTIONS: "true",
  NODE_OPTIONS: `--import=${pathToFileURL(join(folder, "fetch.mjs"))}`,
  ...env,
});
const runningVersion = () => JSON.parse(readFileSync(join(folder, "state.json"), "utf8")).running;

for (const [name, env, status, message, running] of [
  ["empty fields", { ROLLBACK_FROM: "", ROLLBACK_TO: "" }, 0, /--from 5 --to 4[\s\S]*Nothing was changed/, 5],
  ["both versions", { ROLLBACK_FROM: "5", ROLLBACK_TO: "4" }, 0, /back on rainy-day-api:4 with image cccccccccccc/, 4],
  ["a failing update", { ROLLBACK_FROM: "5", ROLLBACK_TO: "4", FAILING: "update-service" }, 1, /update-service failed/, 5],
  ["one field", { ROLLBACK_FROM: "5", ROLLBACK_TO: "" }, 1, /^Usage:/, 5],
  ["text in a field", { ROLLBACK_FROM: "5", ROLLBACK_TO: "4; secret-text" }, 1, /^Usage:/, 5],
  ["version zero", { ROLLBACK_FROM: "5", ROLLBACK_TO: "0" }, 1, /^Usage:/, 5],
]) {
  test(`on GitHub a rollback with ${name} does the right thing and prints nothing private`, () => {
    const result = cli(["rollback"], onGitHub({ GITHUB_EVENT_NAME: "workflow_dispatch", ...env }));
    assert.equal(result.status, status, result.text);
    assert.match(result.text, message);
    assert.equal(runningVersion(), running);
    for (const value of [...PRIVATE, "secret-text"]) assert.ok(!result.text.includes(value), `${value} was printed`);
  });
}

test("on a computer the versions are options", () => {
  const { GITHUB_ACTIONS: _onlyThere, ...env } = onGitHub();
  assert.equal(cli(["rollback", "--from", "5", "--to", "4"], env).status, 0);
  assert.equal(runningVersion(), 4);
});

test("after a rollback a merge stops and a release by hand goes on", () => {
  const paused = { running: 4 };
  const merge = cli(["release", "production"], onGitHub({ GITHUB_EVENT_NAME: "push" }), paused);
  assert.equal(merge.status, 1);
  assert.match(merge.text, /Automatic releases are paused, because someone went back to rainy-day-api:4/);
  assert.doesNotMatch(merge.text, /Building|Registered/);
  assert.equal(runningVersion(), 4);

  const byHand = cli(["release", "production"], onGitHub({ GITHUB_EVENT_NAME: "workflow_dispatch" }), paused);
  assert.equal(byHand.status, 0, byHand.text);
  assert.equal(runningVersion(), 6);
});

for (const [failing, status, message] of [
  ["nothing", 0, /The web app is live on \w+: \S+ with commit bbbbbbbbbbbb/],
  ["pnpm", 1, /version from before[\s\S]*pnpm --filter failed\./],
  ["put-object", 1, /version from before[\s\S]*aws s3api put-object failed \(AccessDeniedException\)\./],
]) {
  test(`on GitHub a web release where ${failing} fails prints nothing private`, () => {
    for (const environment of ["staging", "production"]) {
      const result = cli(["web", environment], onGitHub({ FAILING: failing, WEB_BUCKET: BUCKETS[environment] }));
      assert.equal(result.status, status, result.text);
      assert.match(result.text, message);
      for (const value of PRIVATE) assert.ok(!result.text.includes(value), `${value} was printed`);
    }
  });
}

test("on GitHub an unexpected error gives no reason", () => {
  standIn("git", [`if (args[0] === "rev-parse") console.log(${JSON.stringify(NEW_COMMIT)});`]);
  writeFileSync(join(folder, "aws"), `#!${process.execPath}\nconsole.log(${JSON.stringify(`not json ${NOISE}`)});`, { mode: 0o755 });
  const { status, text } = cli(["release", "staging"], { GITHUB_ACTIONS: "true" });
  assert.equal(status, 1);
  assert.match(text, /reason is not shown/);
  for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
});

test("a person sees the whole error", () => {
  standIn("git", ['console.error("fatal: made-up detail"); process.exitCode = 1;']);
  const { status, text } = cli(["release", "staging"]);
  assert.equal(status, 1);
  assert.match(text, /git status failed\. fatal: made-up detail/);
});

for (const args of [[], ["push"], ["release"], ["web"], ["release", "now"], ["web", "now"], ["release", "constructor"],
  ["release", "staging", "production"],
  ["release", "staging", "--empty-account"],
  ["release", "staging", "--other"],
  ["release", "staging", "--without-staging"],
  ["web", "staging", "--without-staging"],
  ["release", "production", "--without-staging", "--without-staging"],
  ["release", "production", "--first-setup", "--without-staging"],
  ["web", "staging", "--first-setup"],
  ["rollback", "production"],
  ["rollback", "--without-staging"],
  ["release", "staging", "--from", "5"],
  ["rollback", "--first-setup"],
  ["rollback", "--from", "5"],
  ["rollback", "--from", "5", "--to", ""],
  ["rollback", "--from", "5", "--to", "x"],
  ["rollback", "--from", "5", "--to", "-4"],
  ["rollback", "--from", "5", "--to", "4", "--to", "3"],
  ["rollback", "--from", "6", "--from", "5", "--to", "4"],
  ["web", "staging", "--to", "4"],
  ["up", "staging"],
  ["down", "--without-staging"],
  ["release", "staging", "--yes"],
]) {
  test(`"${args.join(" ")}" only prints how to use it`, () => {
    const { status, text } = cli(args);
    assert.equal(status, 1);
    assert.match(text, /^Usage:/);
    assert.equal(runningVersion(), 5);
  });
}
