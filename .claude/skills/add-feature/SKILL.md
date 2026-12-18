---
name: add-feature
description: Takes one piece of work from idea to reviewed code - gather what is needed, plan, build, review. Use when the user wants to add a feature or a piece of infrastructure and no plan exists yet.
---

# Add a feature

You run the whole path for one piece of work: what is needed, the plan, the build, the review. `CLAUDE.md` holds the rules; this skill holds the order.

## 1. What is needed

1. Ask: "What would you like to build?" Wait for the answer.
2. Before any follow-up question, read the repository for what already exists: related routes, components, shared packages, infrastructure files, and a similar piece of work to follow. For infrastructure, also read what is already defined under `infra` and, read-only, what exists on AWS.
3. Tell the user what you found in five to ten short points: the files that matter, the pattern you would follow, and the questions the reading raised.
4. Ask the open questions one at a time. Cover: what it does, which parts change (API, web app, infrastructure), the screens, the data, the AWS resources and their rough monthly cost, and anything that cannot be undone.

Go on to the plan when the user says so ("looks good", "go on", "save it").

## 2. The plan

Start the `planner` agent with everything gathered. It writes ONE file: `docs/01-plans/<N>-<short-name>-plan.md`.

When it returns:

1. Read the plan file.
2. Give the user a short summary.
3. Settle every open question in it with the user, one at a time, and write each answer into the plan.
4. Then the `codex-plan-review` skill applies: ask "Send this plan to Codex for review?" and follow that skill.

Building starts only when the user picks the todo up or says go.

## 3. The build

Create a short branch first (`feature/<name>`, `fix/<name>` or `task/<name>`).

Count the plan's steps and split the work so no agent holds too much:

- Up to 4 steps: one `executor` agent with all of them.
- 5 to 8 steps: two, run one after the other. Infrastructure and API first, then the web app.
- 9 or more: three, in this order: shared packages and database, then API and infrastructure, then the web app.

Each `executor` is given the plan's path, the exact step numbers to build, the instruction to build nothing else, and what earlier executors already did.

Executors never apply infrastructure. When the plan creates or changes AWS resources, show the user the `terraform plan` output in plain words with the monthly cost, and apply only on their yes.

## 4. The review

When the build is finished, start the `reviewer` agent with the plan's path and the list of changed files. When the work touches infrastructure, permissions, sign-in, uploads or secrets, also start the `security-reviewer` agent.

- A "must fix" finding: start an `executor` to fix it, then review again.
- Only "should fix" findings: show them and ask whether to fix them.
- Clean: go on.

## 5. The end

Tell the user in a few lines: what was built, what they need to do (apply, approve, decide), and how to check it by hand. Suggest the `my-commit` skill.

## Rules

- Never skip part 1. Always read the code before asking follow-up questions.
- One question at a time.
- Never build without the user's approval of the plan.
- Never create, change or delete anything on AWS without the user's yes for that exact action.
- If an executor fails or gets stuck, tell the user. Do not retry blindly.
