import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLI = fileURLToPath(new URL("./cli.mjs", import.meta.url));

// Made-up values that stand for what must never reach a public log.
const PRIVATE = ["000011112222", "made-up-password", "https://signed.example.com/?X-Amz-Signature=abc", "/home/someone/secret"];
const NOISE = PRIVATE.join(" ");
const ARN = "arn:aws:ecs:us-east-1:000011112222";
const REPO = "000011112222.dkr.ecr.us-east-1.amazonaws.com/rainy-day-api";

const definition = (family) => ({
  family,
  executionRoleArn: "arn:aws:iam::000011112222:role/rainy-day-api-execution",
  containerDefinitions: [{ name: "api", image: `${REPO}:set-by-release` }],
});
const released = {
  id: "2",
  status: "PRIMARY",
  taskDefinition: `${ARN}:task-definition/rainy-day-api:6`,
  rolloutState: "COMPLETED",
};
const ANSWERS = {
  "describe-services": {
    services: [
      {
        status: "ACTIVE",
        taskDefinition: `${ARN}:task-definition/rainy-day-api:5`,
        deployments: [
          { id: "1", status: "PRIMARY", taskDefinition: `${ARN}:task-definition/rainy-day-api:5`, rolloutState: "COMPLETED" },
        ],
      },
    ],
  },
  "describe-repositories": { repositories: [{ repositoryUri: REPO }] },
  "describe-task-definition": {
    taskDefinition: definition("rainy-day-api-template"),
    tags: [{ key: "Project", value: "rainy-day-insurance-platform" }],
  },
  "register-task-definition": { taskDefinition: { taskDefinitionArn: `${ARN}:task-definition/rainy-day-api:6` } },
  "update-service": { service: { deployments: [released] } },
  "list-tasks": { taskArns: ["task-6"] },
  "describe-tasks": {
    tasks: [
      {
        taskDefinitionArn: released.taskDefinition,
        lastStatus: "RUNNING",
        healthStatus: "HEALTHY",
        containers: [{ name: "api", image: `${REPO}:bbbbbbbbbbbb`, healthStatus: "HEALTHY" }],
      },
    ],
  },
};

let folder;

/** Puts a stand-in for a program first on the path. */
function standIn(program, lines) {
  writeFileSync(join(folder, program), [`#!${process.execPath}`, "const args = process.argv.slice(2);", ...lines].join("\n"), {
    mode: 0o755,
  });
}

before(() => {
  folder = mkdtempSync(join(tmpdir(), "release-cli-"));
  standIn("git", ['if (args[0] === "rev-parse") console.log("bbbbbbbbbbbb");']);
  standIn("docker", [
    `console.log(${JSON.stringify(NOISE)}); console.error(${JSON.stringify(NOISE)});`,
    "if (args[0] === process.env.FAILING) process.exitCode = 1;",
  ]);
  standIn("aws", [
    `const answers = ${JSON.stringify(ANSWERS)};`,
    `const fail = (code) => { console.error("\\nAn error occurred (" + code + ") when calling: " + ${JSON.stringify(NOISE)}); process.exit(254); };`,
    'if (args[1] === "describe-images") fail("ImageNotFoundException");',
    'else if (args[1] === process.env.FAILING) fail("AccessDeniedException");',
    'else if (args[1] === "get-login-password") console.log("made-up-password");',
    "else {",
    `  console.error(${JSON.stringify(NOISE)});`,
    '  const { existsSync, writeFileSync } = require("node:fs");',
    '  const marker = __dirname + "/released";',
    '  if (args[1] === "update-service") writeFileSync(marker, "");',
    '  if (args[1] === "describe-services" && existsSync(marker)) answers[args[1]].services[0].deployments = answers["update-service"].service.deployments;',
    "  console.log(JSON.stringify(answers[args[1]]));",
    "}",
  ]);
  standIn("pnpm", [
    `console.log(${JSON.stringify(NOISE)}); console.error(${JSON.stringify(NOISE)});`,
    'if (process.env.FAILING === "pnpm") process.exitCode = 1;',
  ]);
  mkdirSync(join(folder, "apps/web/dist/assets"), { recursive: true });
  writeFileSync(join(folder, "apps/web/dist/index.html"), "<p>new</p>");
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

function cli(args, env = {}) {
  const { GITHUB_ACTIONS: _ignored, ...rest } = process.env;
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: "utf8",
    env: { ...rest, PATH: `${folder}${delimiter}${process.env.PATH}`, ...env },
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
    const { status, text } = cli(["release"], { GITHUB_ACTIONS: "true", FAILING: failing });
    assert.equal(status, 1);
    assert.match(text, message);
    for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
  });
}

test("on GitHub a whole release prints nothing private", () => {
  const { status, text } = cli(["release"], {
    GITHUB_ACTIONS: "true",
    NODE_OPTIONS: `--import=${pathToFileURL(join(folder, "fetch.mjs"))}`,
  });
  assert.equal(status, 0, text);
  assert.match(text, /The API is live: rainy-day-api:6 with image bbbbbbbbbbbb/);
  for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
});

for (const [failing, status, message] of [
  ["nothing", 0, /The web app is live: \S+ with commit bbbbbbbbbbbb/],
  ["pnpm", 1, /version from before[\s\S]*pnpm --filter failed\./],
  ["put-object", 1, /version from before[\s\S]*aws s3api put-object failed \(AccessDeniedException\)\./],
]) {
  test(`on GitHub a web release where ${failing} fails prints nothing private`, () => {
    const result = cli(["web"], {
      GITHUB_ACTIONS: "true",
      FAILING: failing,
      WEB_BUCKET: `rainy-day-insurance-platform-web-${"0".repeat(26)}`,
      NODE_OPTIONS: `--import=${pathToFileURL(join(folder, "fetch.mjs"))}`,
    });
    assert.equal(result.status, status, result.text);
    assert.match(result.text, message);
    for (const value of PRIVATE) assert.ok(!result.text.includes(value), `${value} was printed`);
  });
}

test("on GitHub an unexpected error gives no reason", () => {
  standIn("git", ["process.exitCode = 0;"]);
  writeFileSync(join(folder, "aws"), `#!${process.execPath}\nconsole.log(${JSON.stringify(`not json ${NOISE}`)});`, { mode: 0o755 });
  const { status, text } = cli(["release"], { GITHUB_ACTIONS: "true" });
  assert.equal(status, 1);
  assert.match(text, /reason is not shown/);
  for (const value of PRIVATE) assert.ok(!text.includes(value), `${value} was printed`);
});

test("a person sees the whole error", () => {
  standIn("git", ['console.error("fatal: made-up detail"); process.exitCode = 1;']);
  const { status, text } = cli(["release"]);
  assert.equal(status, 1);
  assert.match(text, /git status failed\. fatal: made-up detail/);
});

for (const args of [[], ["push"], ["release", "now"], ["release", "--empty-account"], ["release", "--other"], ["web", "--first-setup"]]) {
  test(`"${args.join(" ")}" only prints how to use it`, () => {
    const { status, text } = cli(args);
    assert.equal(status, 1);
    assert.match(text, /^Usage:/);
  });
}
