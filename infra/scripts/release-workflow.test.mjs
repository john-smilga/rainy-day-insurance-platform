import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/release-api.yml");
const role = read("infra/release.tf");

test("the role trusts the workflow by its real name", () => {
  const [, name] = /^name: (.+)$/m.exec(workflow);
  assert.ok(role.includes(`"\${local.github_claims}:workflow" = "${name}"`));
});

test("it runs only for main and always releases the newest main", () => {
  assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]$/m);
  assert.match(workflow, /^ {4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(workflow, /^ {10}ref: main$/m);
  assert.doesNotMatch(workflow, /pull_request/);
});

test("it may read the code and ask for a sign-in token, nothing else", () => {
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.match(workflow, /^permissions:\n {2}contents: read\n {2}id-token: write\n\n/m);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /mask-aws-account-id: true/);
});

test("a running release is never cancelled, and other branches have their own queue", () => {
  assert.match(workflow, /^concurrency:\n {2}group: release-api-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false$/m);
});

test("every action in every workflow is pinned to a full commit", () => {
  for (const text of [workflow, read(".github/workflows/checks.yml")]) {
    const actions = text.match(/uses: .+/g);
    assert.ok(actions.length > 0);
    for (const action of actions) assert.match(action, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  }
});

test("everything the image is built from starts a release", () => {
  const copied = [...read("apps/api/Dockerfile").matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap(([, files]) => files.split(" "));
  const paths = [...workflow.matchAll(/^ {6}- ([^\s:]+)$/gm)].map(([, path]) => path);
  assert.ok(copied.length > 0);
  for (const file of copied) {
    assert.ok(paths.some((path) => path === file || (path.endsWith("/**") && file.startsWith(path.slice(0, -2)))), file);
  }
});
