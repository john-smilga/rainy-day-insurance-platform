import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const terraform = read("infra/release.tf");
const environments = read("infra/environments.tf");
const pathsOf = (workflow) => [...workflow.matchAll(/^ {6}- ([^\s:]+)$/gm)].map(([, path]) => path);

const SHARED = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];
const SCRIPTS = ["infra/scripts/cli.mjs", "infra/scripts/common.mjs"];

const RELEASES = [
  {
    key: "api",
    name: "Release the API",
    resource: "release",
    roleName: '"${each.value.api_name}-release"',
    role: "rainy-day-api-release",
    command: "release",
    paths: [...SHARED, ...SCRIPTS, "apps/api/**", ".dockerignore", "infra/scripts/api.mjs"],
  },
  {
    key: "web",
    name: "Release the web app",
    resource: "release_web",
    roleName: "each.value.web_release_role",
    role: "rainy-day-web-release",
    command: "web",
    paths: [...SHARED, ...SCRIPTS, "apps/web/**", ".nvmrc", "infra/scripts/web.mjs"],
  },
];

for (const { key, name, resource, roleName, role, command, paths } of RELEASES) {
  const workflow = read(`.github/workflows/release-${key}.yml`);

  test(`${key}: its own role trusts it by its real name`, () => {
    const [block] = new RegExp(`^resource "aws_iam_role" "${resource}" \\{[\\s\\S]*?^\\}`, "m").exec(terraform);
    assert.ok(workflow.includes(`\nname: ${name}\n`));
    assert.ok(block.includes(`:workflow" = "${name}"`));
    assert.match(block, /^ {2}name +=/m);
    assert.ok(block.includes(`= ${roleName}`));
    assert.match(workflow, new RegExp(`:role/${role}$`, "m"));
    assert.match(workflow, new RegExp(`- run: node infra/scripts/cli\\.mjs ${command}$`, "m"));
  });

  test(`${key}: it runs only for main and always releases the newest main`, () => {
    assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]$/m);
    assert.match(workflow, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
    assert.match(workflow, /^ {10}ref: main$/m);
    assert.doesNotMatch(workflow, /pull_request/);
  });

  test(`${key}: it starts for exactly the files it is made of`, () => {
    assert.deepEqual(pathsOf(workflow).sort(), [...paths, `.github/workflows/release-${key}.yml`].sort());
  });

  test(`${key}: it may read the code and ask for a sign-in token, nothing else`, () => {
    assert.equal(workflow.match(/permissions:/g).length, 1);
    assert.match(workflow, /^permissions:\n {2}contents: read\n {2}id-token: write\n\n/m);
    assert.match(workflow, /persist-credentials: false/);
    assert.match(workflow, /mask-aws-account-id: true/);
  });

  test(`${key}: a running release is never cancelled, and the queue is its own`, () => {
    const queue = `concurrency:\n  group: release-${key}-\${{ github.ref }}\n  cancel-in-progress: false\n`;
    assert.ok(workflow.includes(`\n${queue}`));
  });
}

test("the production environment holds the names the workflows use", () => {
  assert.match(environments, /^ {6}api_name += local\.api_name$/m);
  assert.match(environments, /^ {6}web_release_role = "rainy-day-web-release"$/m);
  assert.match(read("infra/versions.tf"), /^ {2}api_name = "rainy-day-api"$/m);
});

test("the web app's packages are installed before the sign-in", () => {
  const workflow = read(".github/workflows/release-web.yml");
  const install = workflow.indexOf("pnpm install --frozen-lockfile");
  assert.ok(install > 0 && install < workflow.indexOf("configure-aws-credentials"));
});

test("the rollback starts by hand only, on main, with its own role and queue", () => {
  const workflow = read(".github/workflows/rollback-api.yml");
  const [block] = /^resource "aws_iam_role" "rollback" \{[\s\S]*?^\}/m.exec(terraform);
  assert.match(workflow, /^name: Roll back the API$/m);
  assert.ok(block.includes(':workflow" = "Roll back the API"') && block.includes('"${local.api_name}-rollback"'));
  assert.match(workflow, /:role\/rainy-day-api-rollback$/m);
  assert.match(workflow, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n/m);
  assert.doesNotMatch(workflow, /^ {2}(push|pull_request|schedule|workflow_run|workflow_call)/m);
  assert.match(workflow, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(workflow, /^ {10}ref: main$/m);
  assert.match(workflow, /^permissions:\n {2}contents: read\n {2}id-token: write\n\n/m);
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /mask-aws-account-id: true/);
  const queue = "rollback-api-${{ github.ref }}-${{ (inputs.from || inputs.to) && 'switch' || 'look' }}";
  assert.ok(workflow.includes(`\nconcurrency:\n  group: ${queue}\n  cancel-in-progress: false\n`));
});

test("what a person types never becomes part of a command", () => {
  const workflow = read(".github/workflows/rollback-api.yml");
  assert.deepEqual(workflow.match(/^.*\$\{\{ inputs.*$/gm), [
    "          ROLLBACK_FROM: ${{ inputs.from }}",
    "          ROLLBACK_TO: ${{ inputs.to }}",
  ]);
  assert.deepEqual(workflow.match(/run: .*/g), ["run: node infra/scripts/cli.mjs rollback"]);
});

test("every action in every workflow is pinned to a full commit", () => {
  for (const file of ["checks", "release-api", "release-web", "rollback-api"]) {
    const actions = read(`.github/workflows/${file}.yml`).match(/uses: .+/g);
    assert.ok(actions.length > 0);
    for (const action of actions) assert.match(action, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  }
});

test("everything the image is built from starts a release", () => {
  const copied = [...read("apps/api/Dockerfile").matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap(([, files]) => files.split(" "));
  const paths = pathsOf(read(".github/workflows/release-api.yml"));
  assert.ok(copied.length > 0);
  for (const file of copied) {
    assert.ok(paths.some((path) => path === file || (path.endsWith("/**") && file.startsWith(path.slice(0, -2)))), file);
  }
});
