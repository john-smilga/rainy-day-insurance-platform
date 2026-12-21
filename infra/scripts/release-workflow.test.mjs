import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ENVIRONMENTS } from "./environments.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const terraform = read("infra/release.tf");
const environments = read("infra/environments.tf");
const pathsOf = (workflow) => [...workflow.matchAll(/^ {6}- ([^\s:]+)$/gm)].map(([, path]) => path);

const SHARED = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];
const SCRIPTS = [
  ...["cli", "common", "environments", "promotion", "site"].map((name) => `infra/scripts/${name}.mjs`),
  "tests/site.test.mjs",
];

const RELEASES = [
  {
    key: "api",
    name: "Release the API",
    resource: "release",
    roleField: "api_release_role",
    roles: { staging: "rainy-day-api-staging-release", production: "rainy-day-api-release" },
    command: "release",
    // The checks of the site use a part of web.mjs.
    paths: [...SHARED, ...SCRIPTS, "apps/api/**", ".dockerignore", "infra/scripts/api.mjs", "infra/scripts/run-once.mjs", "infra/scripts/web.mjs"],
    passedOn: ["commit", "attempt", "template"],
    // Only the API's release asks for the sign-in, so a web release that comes first still passes.
    siteTest: { SITE: "staging", SIGN_IN: '"true"' },
  },
  {
    key: "web",
    name: "Release the web app",
    resource: "release_web",
    roleField: "web_release_role",
    roles: { staging: "rainy-day-web-staging-release", production: "rainy-day-web-release" },
    command: "web",
    paths: [...SHARED, ...SCRIPTS, "apps/web/**", ".nvmrc", "infra/scripts/web.mjs"],
    passedOn: ["commit", "attempt"],
    siteTest: { SITE: "staging", COMMIT: "${{ steps.release.outputs.commit }}" },
  },
];

/** The lines of one environment in infra/environments.tf. */
const settingsOf = (name) => new RegExp(`^ {4}${name} = \\{\\n(?: {6}.*\\n)+`, "m").exec(environments)[0];
/** The text of one job. */
const jobOf = (workflow, name) => new RegExp(`^ {2}${name}:\\n(?: {4}.*\\n|\\n(?= {4}))+`, "m").exec(`${workflow}\n`)[0];
const envLines = (values) => Object.entries(values).map(([name, value]) => `          ${name}: ${value}\n`).join("");

for (const { key, name, resource, roleField, roles, command, paths, passedOn, siteTest } of RELEASES) {
  const workflow = read(`.github/workflows/release-${key}.yml`);
  const jobs = { staging: jobOf(workflow, "staging"), production: jobOf(workflow, "production") };

  test(`${key}: each job has its own environment and role, and the role trusts exactly that`, () => {
    const [block] = new RegExp(`^resource "aws_iam_role" "${resource}" \\{[\\s\\S]*?^\\}`, "m").exec(terraform);
    assert.ok(workflow.includes(`\nname: ${name}\n`));
    assert.ok(block.includes(`:workflow" = "${name}"`));
    assert.ok(block.includes(':environment:${each.key}"'));
    assert.ok(block.includes(':ref"      = "refs/heads/main"'));
    assert.match(block, new RegExp(`^ {2}name +=.*each\\.value\\.${roleField}$`, "m"));
    for (const [environment, role] of Object.entries(roles)) {
      const job = jobs[environment];
      assert.match(settingsOf(environment), new RegExp(`^ {6}${roleField} += "${role}"$`, "m"));
      assert.match(job, new RegExp(`:role/${role}$`, "m"));
      assert.ok(job.includes(`    environment:\n      name: ${environment}\n      url: ${ENVIRONMENTS[environment].site}\n`));
      assert.match(job, new RegExp(`run: node infra/scripts/cli\\.mjs ${command} ${environment}$`, "m"));
    }
  });

  test(`${key}: staging takes the newest main, and production exactly what staging tested`, () => {
    assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]$/m);
    assert.doesNotMatch(workflow, /pull_request/);
    assert.match(jobs.staging, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
    assert.match(jobs.staging, /^ {10}ref: main$/m);
    // The API's staging release compares the new commit with the live one in the history.
    if (key === "api") assert.ok(jobs.staging.includes("          ref: main\n          fetch-depth: 0\n"));
    assert.match(jobs.production, /^ {4}needs: staging$/m);
    assert.doesNotMatch(jobs.production, /^ {4}if:/m);
    assert.ok(jobs.production.includes("          ref: ${{ needs.staging.outputs.commit }}\n          fetch-depth: 0\n"));
    assert.ok(jobs.production.includes("    name: Production (${{ needs.staging.outputs.commit }})\n"));
    const outputs = passedOn.map((value) => `      ${value}: \${{ steps.release.outputs.${value} }}\n`).join("");
    assert.ok(jobs.staging.includes(`    outputs:\n${outputs}`));
    const received = passedOn.map((value) => [`STAGING_${value.toUpperCase()}`, `\${{ needs.staging.outputs.${value} }}`]);
    assert.ok(jobs.production.includes(envLines(Object.fromEntries(received))));
  });

  test(`${key}: the staging site is tested after the release`, () => {
    const step = `      - run: node --test tests/site.test.mjs\n        env:\n${envLines(siteTest)}`;
    assert.ok(jobs.staging.trimEnd().endsWith(step.trimEnd()));
  });

  test(`${key}: it starts for exactly the files it is made of`, () => {
    assert.deepEqual(pathsOf(workflow).sort(), [...paths, `.github/workflows/release-${key}.yml`].sort());
  });

  test(`${key}: it may read the code and ask for a sign-in token, nothing else`, () => {
    assert.equal(workflow.match(/permissions:/g).length, 1);
    assert.match(workflow, /^permissions:\n {2}contents: read\n {2}id-token: write\n\n/m);
    for (const job of Object.values(jobs)) {
      assert.match(job, /persist-credentials: false/);
      assert.match(job, /mask-aws-account-id: true/);
    }
  });

  test(`${key}: a running release is never cancelled, and waiting for an approval holds up no other environment`, () => {
    const queue = (environment) => `    concurrency:\n      group: release-${key}-${environment}-\${{ github.ref }}\n      cancel-in-progress: false\n`;
    assert.ok(jobs.staging.includes(queue("staging")));
    assert.ok(jobs.production.includes(`${queue("production")}      queue: max\n`));
    assert.equal(workflow.match(/concurrency:/g).length, 2);
  });
}

test("the scripts and Terraform use the same names for each environment", () => {
  for (const [name, { site, api, service, bucketName }] of Object.entries(ENVIRONMENTS)) {
    const block = settingsOf(name);
    const valueOf = (field) =>
      new RegExp(`^ {6}${field} += (.+)$`, "m")
        .exec(block)[1]
        .replace(/^local\.(\w+)$/, (_text, local) => new RegExp(`^ {2}${local} += (".+")$`, "m").exec(read("infra/versions.tf"))[1])
        .replaceAll('"', "")
        .replace("${local.domain}", "rainydayplatform.com");
    assert.equal(`https://${valueOf("host")}`, site);
    assert.equal(`https://${valueOf("api_host")}`, api);
    assert.equal(valueOf("api_name"), service);
    assert.match(`${valueOf("web_name")}-${"0".repeat(26)}`, bucketName);
  }
});

test("both GitHub environments take only main, and production needs an approval that nobody skips", () => {
  const settings = (name) => JSON.parse(read(`.github/environments/${name}.json`));
  for (const name of ["staging", "production"]) {
    assert.deepEqual(settings(name).deployment_branch_policy, { protected_branches: false, custom_branch_policies: true });
    assert.equal(settings(name).can_admins_bypass, false);
  }
  assert.equal(settings("staging").reviewers, null);
  // The real id is filled in when the file is sent.
  assert.deepEqual(settings("production").reviewers, [{ type: "User", id: 0 }]);
});

test("the web app's packages are installed before the sign-in", () => {
  for (const name of ["staging", "production"]) {
    const job = jobOf(read(".github/workflows/release-web.yml"), name);
    const install = job.indexOf("pnpm install --frozen-lockfile");
    assert.ok(install > 0 && install < job.indexOf("configure-aws-credentials"));
  }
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
  for (const file of ["checks", "preview", "release-api", "release-web", "rollback-api"]) {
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
