# Instructions for every agent and reviewer in this repository

This file is read by Codex and by every review agent. `CLAUDE.md` holds the fuller rules for building; the points below are the ones a reviewer checks against.

## The project

- A multi-tenant insurance platform and the AWS infrastructure that runs it.
- `apps/api`: Express 5, TypeScript. `apps/web`: React 19, Vite, Tailwind CSS v4.
- Package manager: pnpm, with Turborepo. Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
- AWS region: `us-east-1`. Infrastructure is defined as code with Terraform.
- The repository is public. The `docs` folder is private and ignored by git.

## What a review looks for

- Does the change do what its plan says, and does it work against the code as it is today?
- Secrets: nothing printed, logged, committed or passed on a command line.
- Status notes, goals or roadmap talk in a committed file. Those belong in `docs`.
- Private details in committed files: no AWS account id, access key, real email address, phone number, home folder path, private host name, or employer or client name.
- AWS permissions wider than the task needs.
- AWS resources that cost money and are left running, or that cannot be found and removed later (missing tags).
- Anything that cannot be undone: deleted data, a replaced database, a destroyed resource.
- Data from outside used before it is checked.
- One tenant able to read or change another tenant's data.
- Missing tests for new behaviour.
- A change that breaks when the new API runs with the old web app, or the new web app with the old API. That is a design problem. It ships as separate steps.

## What a review leaves out

- One-in-a-million cases that normal use cannot produce.
- Style points a formatter or the type checker would settle.
- Suggestions to split ordinary work into phases, or to add compatibility layers, where neither deploy order would break.
- A point the plan's "Review log" says was left out on purpose.

## How a review is written

- Plain everyday words, short sentences.
- Problems first, most serious first. Each one names the file and function, what is wrong, and a concrete fix.
- No markdown tables: plain lists, one item per line. No blockquotes. No personal names.
- Reviews are read-only. A reviewer never edits files, never runs a command that writes to AWS, never connects to a database.

## Rules that hold for every change

- A commit message is one plain sentence. No `Co-Authored-By` line, no "Generated with" line, no session link.
- All code is original to this project. Nothing copied from another codebase.
- Nothing is created, changed or deleted on AWS without the user's yes for that exact action.
- Examples and tests use made-up data only.
