---
name: todos
description: The project's todo list, kept in docs/02-todos (not in git), one file per state - pending, in progress, completed, parked - plus a file for issues nobody owns yet. Use when the user says "new todo", "next todo", "all todos", "take todo", "done todo", "park todo", "new issue" or "attach plan", plainly refers to the saved todo list, or when an agreed plan must be attached to its todo.
---

# Todos

One list, one folder: `docs/02-todos/`. Read its `README.md` first; it has the files, the line shape and the rules. In short:

- `01-pending.md`: not started, easiest at the top.
- `02-in-progress.md`: taken; the line ends with `taken <YYYY-MM-DD>`.
- `03-completed.md`: done; the line ends with the finishing commit's short sha. Newest 20 kept.
- `04-parked.md`: set aside by the user; never picked up unless the user says so.
- `05-issues.md`: things seen going wrong that no item owns yet. Not todos.

An item is one line that stands on its own and ends with its plan's path when one exists. A line moves between the files; it is never reworded, reordered or deleted on the way. The folder is not in git: never commit it, never name it in a commit or a pull request.

The big list of everything that could ever be built is `docs/ROADMAP.md`. A roadmap step becomes a todo only when the user picks it.

## Commands

**`new todo <text>`**
1. Rewrite the text into one line that stands on its own: which part (API, web app, infrastructure) and what should change. Keep the meaning, drop the chatter.
2. Put it into `01-pending.md` where its size belongs, least work first. Roughly right is enough.
3. Reply with the line as written. Nothing else: read no code, start no plan, ask no question.

**`next todo`** or **`all todos`**
1. Read `01-pending.md` and `02-in-progress.md`. Print pending numbered, then in progress.
2. The user picks. Move each picked line to `02-in-progress.md` with the day. Then the normal flow starts: a plan first if the work needs one.

**`take todo <item>`**: only the move to `02-in-progress.md`.

**`park todo <item>`**: move the line to `04-parked.md` with the day and the user's reason.

**`new issue <text>`**: add one line to `05-issues.md` with the day and where it was seen.

**`attach plan <path>`**
1. The path must be an existing file under `docs/01-plans/`. If not, say so and stop.
2. Find the item the plan is for. Ask one question only when it is unclear.
   - No item yet: write one line for it, ending with the path, into `01-pending.md`.
   - In `01-pending.md`: make the line end with this path.
   - In `02-in-progress.md`: move it back to `01-pending.md` without the "taken" note, ending with this path. A plan still being agreed is not work in progress.
   - In `04-parked.md`: leave it and tell the user.
3. Reply with the line as written. Nothing is built.

**`done todo <item>`**
1. Move the line to the top of `03-completed.md` with the short sha of the commit that finished it. Drop the "taken" note.
2. No commit yet: say so and leave the item where it is.
3. The commit covers only part of it: do not move it. Ask the user one question: close it and add the rest as a new item, keep it in progress, or park it.
4. Cancelled: move it to `03-completed.md` with `dropped` in place of the sha.

## Rules

- "Done" or "finished" said about a build or a test is not a todo command.
- Never reorder, reword or delete other lines.
- `03-completed.md` keeps the newest 20 lines. Pending is never trimmed.
- The bookkeeping is silent. Say only that the todo was added, taken, parked or closed.
