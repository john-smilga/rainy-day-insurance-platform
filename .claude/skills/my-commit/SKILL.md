---
name: my-commit
description: The commit flow for this repository - short branch, the checks, a required Codex review of the diff, a one-sentence commit of files staged by name, push, pull request. Use when the user asks to commit, push or open a pull request.
---

# Commit

Nothing below is skipped or reordered. Every step that leaves the machine waits for the user's yes, except the Codex review in step 4.

## 0. Look first

Run `git status` and `git diff`. Tell the user in two or three lines what would be committed. If the changes belong to more than one piece of work, say so and ask which to commit.

## 1. The branch

Never commit on `main`. If the work is on `main`, create a branch and carry the changes over: `feature/<name>` for new things, `fix/<name>` for repairs, `task/<name>` for chores.

## 2. The checks

Run, in this order, and stop at the first failure:

1. `pnpm lint`
2. `pnpm typecheck`
3. `pnpm test`
4. `pnpm build`
5. For changes under `infra`: `terraform fmt -check -recursive infra`, then `validate` and `test` with `terraform -chdir=infra` and `terraform -chdir=infra/state`.

A failure is fixed before anything is committed. Never commit past a red check, and never switch a check off to get past it.

## 3. The private-details check

The repository is public. Before staging, look through the diff for anything that must not be there:

- a secret, key, token or password
- an AWS account id (a 12-digit number) or an access key
- a real email address, a phone number, a home folder path
- an employer or client name
- a status note, a goal or a "not built yet" line in the README or a code comment
- anything under `docs`, a Terraform state file or a variable file

Anything found is removed before going on. If it was already committed locally, tell the user: it must come out of the history before a push.

## 4. Codex review of the diff

Required before every commit. Run it without asking the user. A review of the plan, or by another agent, does not replace it.

The command below sends every changed file, new ones included. So first run `git status --short --untracked-files=all`: it must list only files of this piece of work. Step 3 must have covered the staged diff, the unstaged diff and every new file, which `git diff` does not show. If anything else is listed, stop and ask the user what to do with it.

```bash
<codex> review -c model_reasoning_effort="high" --uncommitted
```

`<codex>` is what `.claude/scripts/codex-bin.sh` prints. The command takes no prompt; Codex reads its rules from `AGENTS.md`. Show the findings to the user. Fix the serious ones before committing. A finding that is a trade-off is explained and the user decides.

If Codex cannot run, tell the user and stop. It is skipped only when the user says so for that commit.

## 5. The commit

1. Stage files by name. Never `git add -A` or `git add .`.
2. Read the staged list (`git diff --cached --stat`) and check nothing from step 3 slipped in.
3. Commit with one plain sentence saying what changed. No body. No `Co-Authored-By` line, no "Generated with" line, no session link.

## 6. Close the todo

If the commit finishes a todo in `docs/02-todos/02-in-progress.md`, close it with the `todos` skill (`done todo`) and the commit's short sha. If it finishes only part of it, ask the user what to do with the rest.

## 7. Push and pull request

Ask: "Push and open a pull request?" On yes:

1. `git push -u origin <branch>`
2. `gh pr create` with a short title and one or two sentences saying what it is for. No file lists, no checklists, no Claude line.

Tell the user in chat anything a reviewer should know that does not belong in the pull request text: what has to be applied on AWS, what it costs, how to check it.

## 8. Merge

Merging is the user's decision. Never merge unasked, never force-push, never rewrite pushed history without the user's yes for that exact action.

## Rules

- Applying infrastructure is not part of a commit. `terraform apply` happens only on the user's yes, after they have seen the plan.
- Nothing under `docs` is ever committed or named in a commit or a pull request.
