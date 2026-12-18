#!/usr/bin/env node
// PreToolUse hook for ExitPlanMode: a plan leaves plan mode only after the user
// was asked about a Codex review, and, on a yes, after Codex has reviewed it.
//
// The plan text carries one of three marker lines:
//   requested  - the user said yes: run the review now
//   declined   - the user said no: let the plan through
//   completed  - a review ran and its points are folded in: let the plan through
// A plan with no marker is sent back with the question to ask the user.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const REQUESTED = 'Codex plan review: requested';
const DECLINED = 'Codex plan review: declined by user';
const COMPLETED = 'Codex plan review: completed';
const MAX_REASON_CHARS = 50_000;
const REVIEW_TIMEOUT_MS = 240_000;

function deny(reason) {
  const text =
    reason.length > MAX_REASON_CHARS
      ? `${reason.slice(0, MAX_REASON_CHARS)}\n\n[Review cut short by the hook's output limit.]`
      : reason;
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: text,
      },
    })}\n`,
  );
  process.exit(0);
}

async function readStdin() {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function findCodex() {
  const places = [
    process.env.CODEX_CLI,
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, 'codex')),
    join(process.env.HOME ?? '', '.local/bin/codex'),
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
  ];
  return places.find((place) => place && existsSync(place));
}

let event = {};
try {
  const raw = (await readStdin()).trim();
  if (raw) event = JSON.parse(raw);
} catch (error) {
  deny(`Codex plan review could not read the hook input: ${error.message}`);
}

if (event.hook_event_name !== 'PreToolUse' || event.tool_name !== 'ExitPlanMode') {
  process.exit(0);
}

const plan = String(event.tool_input?.plan ?? event.plan ?? '').trim();

if (!plan || plan.includes(COMPLETED) || plan.includes(DECLINED)) {
  process.exit(0);
}

if (!plan.includes(REQUESTED)) {
  deny(
    [
      'Before leaving plan mode, ask the user one yes/no question and wait: "Send this plan to Codex for review?"',
      'Ask it on its own, with no other question in the same message. Never answer it yourself.',
      'Ask it only when every open question in the plan has been answered by the user. If one is still open, settle it first.',
      `On yes: submit the same plan again with this exact line added, and the review runs: ${REQUESTED}`,
      `On no: submit the same plan again with this exact line added: ${DECLINED}`,
    ].join('\n'),
  );
}

const codex = findCodex();
if (!codex) {
  deny(
    [
      'A Codex review was requested, but the Codex CLI was not found.',
      'Tell the user. Codex must be installed (npm install -g @openai/codex) or CODEX_CLI set to its path before this plan is built.',
    ].join('\n'),
  );
}

const prompt = [
  'Review this implementation plan for the current repository. Read AGENTS.md first.',
  'Do not edit files. Do not write a second plan: the plan is one document that is changed in place.',
  'If the plan has a "Review log" section, do not raise again a point it says was left out on purpose.',
  'Check the plan against the actual code and infrastructure files it names.',
  'Look for: correctness gaps, simpler approaches, security and secrets handling, AWS permissions wider than needed, AWS cost left running, anything that cannot be undone, database and migration risk, missing tests, and operational risk.',
  'The API and the web app deploy separately. A change that would break either deploy order is a design problem.',
  'Keep to what happens in normal use. Leave out one-in-a-million cases.',
  'If the plan is already strong, say so briefly.',
  'Use this exact structure:',
  '# Codex review',
  '## Verdict (design problem, or build details only)',
  '## Problems (most serious first; each with the file, what is wrong, and a concrete fix)',
  '## Suggested changes to the plan (each written so it can be pasted into the plan as is)',
  '## Verification',
  'Writing rules: plain words, short sentences, no markdown tables, no blockquotes, no personal names.',
].join('\n');

const run = spawnSync(
  codex,
  ['exec', '--ephemeral', '--sandbox', 'read-only', '-c', 'model_reasoning_effort="high"', prompt],
  {
    cwd: event.cwd || process.cwd(),
    encoding: 'utf8',
    input: `# The plan\n\n${plan}\n`,
    maxBuffer: 10 * 1024 * 1024,
    timeout: REVIEW_TIMEOUT_MS,
  },
);

if (run.error) {
  deny(`Codex plan review failed before it finished: ${run.error.message}. Tell the user.`);
}

if (run.status !== 0) {
  const details = [run.stderr, run.stdout].filter(Boolean).join('\n').trim();
  deny(
    ['Codex plan review failed. Tell the user before building, with this detail:', details || `Codex exited with status ${run.status}.`].join(
      '\n\n',
    ),
  );
}

const review = run.stdout.trim();
if (!review) {
  deny('Codex plan review returned nothing. Ask the user whether to go on without it.');
}

deny(
  [
    'Codex reviewed the plan. Stay in plan mode. There is one plan: fold the accepted points into it in place, tell the user which points you left out and why, and add a "Review log" line for this round.',
    `If the review found a design problem, fix the plan and submit it again with the line "${REQUESTED}" for another round.`,
    `If it found only build details, fold them in and submit the plan again with this exact line so the hook lets it through: ${COMPLETED}`,
    'Never offer two plans to choose from and never write a second plan file. Build nothing until the user approves the one plan.',
    '',
    '# Codex review of the plan',
    '',
    review,
  ].join('\n'),
);
