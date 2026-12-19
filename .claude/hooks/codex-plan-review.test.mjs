import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('./codex-plan-review.mjs', import.meta.url));

let folder;
let called;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'codex-plan-review-'));
  called = join(folder, 'called');
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Runs the hook on a plan, with a stand-in for Codex that notes it was called. */
function leavePlanMode(plan, { answer = '# Codex review: looks fine', exitCode = 0 } = {}) {
  const codex = join(folder, 'codex');
  const script = [
    `#!${process.execPath}`,
    "const { readFileSync, writeFileSync } = require('node:fs');",
    `writeFileSync(${JSON.stringify(called)}, readFileSync(0, 'utf8'));`,
    `console.log(${JSON.stringify(answer)});`,
    `process.exitCode = ${exitCode};`,
  ];
  writeFileSync(codex, script.join('\n'), { mode: 0o755 });

  const run = spawnSync(process.execPath, [HOOK], {
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_input: { plan } }),
    env: { ...process.env, CODEX_CLI: codex },
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout ? JSON.parse(run.stdout).hookSpecificOutput : undefined;
}

test('a plan without a marker is reviewed at once', () => {
  const output = leavePlanMode('# Add a claims page');
  assert.ok(existsSync(called));
  assert.equal(output.permissionDecision, 'deny');
  assert.match(output.permissionDecisionReason, /Codex reviewed the plan/);
  assert.match(output.permissionDecisionReason, /looks fine/);
});

for (const marker of ['Codex plan review: completed', 'Codex plan review: declined by user']) {
  test(`"${marker}" lets the plan through without a review`, () => {
    assert.equal(leavePlanMode(`# Add a claims page\n\n${marker}`), undefined);
    assert.ok(!existsSync(called));
  });
}

test('a failed review keeps the plan back', () => {
  const output = leavePlanMode('# Add a claims page', { answer: 'not signed in', exitCode: 1 });
  assert.equal(output.permissionDecision, 'deny');
  assert.match(output.permissionDecisionReason, /review failed/);
  assert.match(output.permissionDecisionReason, /not signed in/);
});

test('an empty review keeps the plan back', () => {
  const output = leavePlanMode('# Add a claims page', { answer: '' });
  assert.equal(output.permissionDecision, 'deny');
  assert.match(output.permissionDecisionReason, /returned nothing/);
  assert.doesNotMatch(output.permissionDecisionReason, /without/);
});

for (const [where, questions] of [
  ['directly in the section', '- Which fields?'],
  ['under a subheading', '### API\n\n- Which fields?'],
  ['written as a subheading', '### Which fields?'],
  ['after a settled part', '### API\n\nNone.\n\n### Web app\n\n- Which fields?'],
]) {
  test(`a plan with an open question ${where} is not sent to Codex`, () => {
    const output = leavePlanMode(`# Add a claims page\n\n## Open questions\n\n${questions}\n\n## The change\n\nA page.`);
    assert.equal(output.permissionDecision, 'deny');
    assert.match(output.permissionDecisionReason, /still has open questions/);
    assert.ok(!existsSync(called));
  });
}

test('a plan whose open questions are settled is reviewed', () => {
  leavePlanMode('# Add a claims page\n\n## Open questions\n\nNone.\n\n## The change\n\nA page.');
  assert.ok(existsSync(called));
});
