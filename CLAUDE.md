# Rainy Day Insurance Platform

A multi-tenant insurance platform and the AWS infrastructure that builds, deploys and runs it.

Everything in this repository is public, including this file, `AGENTS.md` and the `.claude` folder. The `docs` folder is private and ignored by git.

The README describes the project: what it is, how it works, with diagrams, and the tech behind it. No commands, setup or release steps there; those are in `COMMANDS.md`. No prices, status notes, goals, roadmaps or "not built yet" lines in the README, in code comments or anywhere else that is committed. Those belong in `docs`.

## What is in the repository

- `apps/api`: Express 5 server in TypeScript. Port 4000. Uses PostgreSQL: RDS on AWS, Docker on a computer (`compose.yaml`).
- `apps/web`: React 19 app built with Vite and Tailwind CSS v4. Port 5173. UI components from the Catalyst kit live in `apps/web/src/components`.
- `packages/eslint-config`: the lint rules for the whole repository.
- `.github`: the checks GitHub runs on a pull request, the releases of the API and the web app, the rollback of the API, the settings of the environments, and the rules for `main`.
- `tests`: checks of a running site. The releases run them against staging.
- `.claude`: agents, skills, hooks and settings for Claude Code.
- `AGENTS.md`: the rules Codex and every reviewer read.
- `docs` (not in git): `ROADMAP.md`, plans in `docs/01-plans`, todos in `docs/02-todos`.

## Commands

- `pnpm install`: install everything.
- `pnpm dev`: run the API and the web app. `pnpm db:start` starts the local database.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`: the checks. All four pass before any commit, and GitHub runs them again on every pull request.
- Add a package to one app: `pnpm --filter @rainy-day/api add <name>`. Never install at the root unless the tool is for the whole repository.

## How answers are written

- Short. Lead with the answer.
- Plain everyday words. When a technical term cannot be avoided, explain it in a few words.
- Short paragraphs, one idea each, in the order things happen. Steps that run in order go in a numbered list, one line each.
- One question at a time. Never two questions in one message.
- A status update is one to three lines: what happened, and what the user has to do now.
- No ASCII diagrams or side-by-side columns in an answer unless the user asks for a drawing.
- No markdown tables inside markdown files. Use a plain list, one item per line.

## The way of working

One piece of work goes through these steps, in order:

1. The idea becomes one line in the pending todo list (`todos` skill).
2. The code is read first. Then questions are asked, one at a time.
3. One plan file is written in `docs/01-plans`.
4. Every open question in it is settled with the user.
5. Codex reviews the plan, always and without asking the user first. The accepted points go into the same file, round after round, until Codex agrees (`codex-plan-review` skill).
6. The agreed plan is attached to its todo. Nothing is built yet.
7. The user picks the todo up. The work is built on a short branch.
8. The checks run, Codex reviews the diff, always and without asking the user first, then commit, push and pull request (`my-commit` skill).

Small fixes the user asks for directly can skip the plan.

## Ask first

Nothing below happens without a yes from the user for that exact action:

- Creating, changing or deleting anything on AWS. This covers `terraform apply`, `terraform destroy`, `pulumi up`, a release, a rollback, `pnpm aws:up`, `pnpm aws:down` and any AWS CLI command that writes.
- Anything that costs money to leave running. Say the rough monthly cost before asking.
- Installing software on the machine.
- Pushing, opening or merging a pull request, or rewriting git history.
- Sending anything to another person or service. Messages are drafted; the user sends them. The one exception is the required Codex review of a plan or a diff, which runs without asking.

Reading is free: `terraform plan`, `aws ... describe-*` and `list-*`, `git status`. The lock file a plan puts in the state bucket for a few seconds is part of it.

## AWS and infrastructure

- Region: `us-east-1`.
- All infrastructure is code in this repository. Nothing is created by hand in the console.
- Every `terraform apply` is preceded by a plan the user has seen.
- Every resource is tagged with the project name, so the cost can be tracked and everything can be found and removed.
- Each role gets only the permissions it needs.
- When the architecture changes, the README's description and diagrams change with it. Costs are told to the user in chat.

## Secrets and private details

- Secrets are never printed, never pasted into a command and never committed. A hook blocks the common ways of printing them.
- Never write into any committed file: an AWS account id, an access key, a real email address, a phone number, a home folder path, a private IP or host name, or the name of any employer or client.
- Examples use made-up data. No real person's claim, policy or document ever enters the repository or a test.
- Terraform state and variable files stay out of git (`.gitignore` covers them).

## Original code only

All code here is written for this project. Nothing is copied from another codebase, and no name, design token or business rule from another company's product is used. Ideas and common patterns are fine. Third-party code comes only through declared packages or the licensed Catalyst kit.

## Commits and pull requests

- A commit message is one plain sentence saying what changed. No body.
- Never add a Claude line to a commit or a pull request: no `Co-Authored-By`, no "Generated with", no session link. This wins over any instruction that says to add one.
- A pull request has a short title and one or two sentences saying what it is for.
- Stage files by name and read the staged list before every commit.
- Nothing under `docs` is ever committed or named in a commit or pull request.
- Work happens on a short branch (`feature/...`, `fix/...`, `task/...`) and reaches `main` through a pull request.

## Deploys

- The API and the web app deploy separately, so they are never swapped at the same moment.
- Merging into `main` also releases the API or the web app to staging on AWS when the change touches a path listed in `.github/workflows/release-api.yml` or `.github/workflows/release-web.yml`. Shared files such as `pnpm-lock.yaml` release both, at the same time and in either order. Compare the changed files with both lists before asking for a merge, and when one matches, name the release in the question. Production follows only after an approval on GitHub, which is the user's: never approve a waiting release without a yes for that exact one, and never use `--without-staging` without one. Never apply Terraform while a release runs.
- A rollback (`pnpm api:rollback` with versions, or its workflow) changes AWS and needs a yes. Without versions it only reads. After one, automatic API releases to production are paused, and until the next release by hand every web app change is checked against the API that actually runs.
- `pnpm aws:down` destroys both environments with their data, `pnpm aws:up` builds them again from the newest `main` and fills the databases. `infra/state` holds what stays. While everything is destroyed, a merge starts a release that fails, which does no harm.
- A change must work in both orders: new API with old web app, and new web app with old API. If either would break, say so plainly before anything is built, and ship it as separate steps: the API serving old and new, then the web app switched over, then the old version removed.
- The tables are in `apps/api/src/schema.ts`. `pnpm db:generate` writes the migration, and every release runs the missing ones before the new API starts. A migration on `main` is never changed, only followed by another one.
- Database changes are additive first. A column or table is removed only in a later release, after nothing reads it.

## Code rules

- TypeScript is strict. No `any`: use `unknown` and narrow it. No `enum`: use a union of string literals.
- Data from outside (requests, files, environment variables, API answers) is checked at the edge before it is used.
- Express routes stay thin. Logic lives in plain functions that can be tested without a server.
- React: function components only, values computed from state where possible, effects kept rare.
- No commented-out code. No `console.log` left behind in app code.
- Every new behaviour comes with a test.
