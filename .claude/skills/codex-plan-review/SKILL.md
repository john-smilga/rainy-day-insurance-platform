---
name: codex-plan-review
description: Gets a plan in docs/01-plans reviewed by Codex and folds the review into the same file. After a plan is written or changed, and only once every open question in it has been answered by the user, ask one yes/no question ("Send this plan to Codex for review?") and wait; on yes, run this skill. Also use when the user asks for a Codex review of a plan or says "Codex workflow".
---

# Codex review of a plan

Codex is the second pair of eyes. It reads the plan and the code, read-only, and says what is wrong. Its points go into the plan. It never writes a plan of its own.

## One plan file

A piece of work has exactly ONE file in `docs/01-plans`: `<N>-<short-name>-plan.md`.

- Codex's review is never saved under `docs`. It goes to a temporary file in the session's scratchpad folder, is read, and its accepted points are folded into the plan.
- No `-codex` file, no `-merged` file, no v2. A new round changes the same file.
- Right under the title the plan carries `## Review log`: one line per round with the day, the verdict, what was folded in, and what was left out and why. This is the only record of the reviews.

## No open questions

A plan goes to Codex only when nothing in it is still waiting on the user: no open question, no "to check", no "proposed, not agreed".

- What the code can answer, check yourself.
- Every decision goes to the user, one question at a time, until none is left.
- A round that raises a new question for the user: settle it before the next round.

## When to ask

When the plan has been written or changed and nothing is open, ask one question and wait:

```
Send this plan to Codex for review?
```

- Ask it on its own, never together with another question.
- Ask once per plan, before the first round. After a yes, every later round of the same plan is sent without asking.
- No: carry on without a review. Never run one unasked.

## The Codex workflow

When the user says "Codex workflow", it means this, in order:

1. Write the plan as its one file and settle every open question.
2. Send it to Codex (the steps below).
3. Fold the accepted points into the same file. A point that is not worth it is left out on purpose, and the user is told which and why. Add the round to the review log.
4. Repeat 2 and 3 until a round finds no design problem. That round is the last.
5. Give the user a short overview in three parts: the problem, how it is solved, the expected result. Then ask whether they agree. On yes, attach the plan to the todo list (`todos` skill, `attach plan <path>`) and stop. Nothing is built.

A design problem is one where the approach would not work, would lose or damage data, would leave AWS open or costly in a way the plan does not say, or would break when the API and the web app deploy in either order. Everything else is a build detail.

## Steps

1. Find Codex: run `.claude/scripts/codex-bin.sh`. It prints the path of the Codex CLI; use it as `<codex>` below. If it fails, tell the user what it printed and stop. Never skip the review silently.

2. Pick the output file: `<scratchpad>/<plan-name>-codex-round-<R>.md`, where `<R>` is the round number. Never under `docs`.

3. Run the review in the background. It can take ten minutes or more.

   ```bash
   <codex> exec -s read-only -c model_reasoning_effort="high" \
     -C <repository root> \
     -o <scratchpad>/<plan-name>-codex-round-<R>.md \
     "<prompt>" < /dev/null
   ```

   `-s read-only` means Codex changes nothing. `< /dev/null` is required: without it a background run waits for typed input and never finishes.

4. The prompt. Fill in the plan's path and the round number:

   ```
   Review the plan in <plan path>, in this repository. Read AGENTS.md first.

   This is an independent review, read-only. Do not change any file, do not run anything
   that writes to AWS, do not connect to any database, do not start servers.

   This is round <R>. The plan is one file that is changed in place after each round. Its
   "Review log" says what earlier rounds found and what was folded in or left out on purpose.
   Do not raise again a point the log says was left out on purpose.

   Check every claim the plan makes against the actual code and infrastructure files: the
   files and functions it names, what they do today, what else uses them, and whether the
   change would work. Look for places the plan misses, parts that contradict each other,
   missing tests, and steps in the wrong order.

   For AWS: check that each resource is needed, that permissions are as narrow as they can
   be, that nothing is open to the internet without need, that everything is tagged and can
   be removed again, and that the cost the plan states is believable.

   Check that no secret, AWS account id, real email address or private detail would end up
   in a committed file: the repository is public.

   Keep to what happens in normal use. Leave out one-in-a-million cases. A point the plan
   lists as accepted is not raised again.

   Write the result in Markdown, starting with "# Codex review of plan <N>, round <R>".
   Sections: Verdict (one short paragraph: a design problem, or build details only),
   Confirmed, Problems (most serious first; each with the file, what is wrong, and a
   concrete fix), Gaps, Suggested changes to the plan (each written so it can be pasted in).

   Writing rules: plain everyday words, short sentences, no markdown tables, no blockquotes,
   no personal names. Refer to code by file path and function name.
   ```

   Add points specific to this plan when there are any. Give Codex the plan and the code, not your own conclusions.

5. When it finishes, check the output file exists and is not empty. Tell the user in plain words: the verdict, then the problems, most serious first, and which ones you agree with and which you do not, with the reason.

6. Fold it in. Put every accepted point where it belongs in the plan, so it reads as one plan and not a plan plus patches. Add one line to `## Review log`:

   `Round <R>, <YYYY-MM-DD>: <verdict>. Folded in: <short list>. Left out: <short list, each with its reason>.`

7. Then, by what the round found:
   - A design problem: say so and start the next round right away, without asking.
   - Only build details: add the line `Codex plan review: completed` under the title, give the overview and ask "agree with the plan?". On yes, attach the plan to its todo and stop.

## If it fails

- "Not found" or exit code 127: the Codex CLI is missing or has moved. Tell the user.
- Not signed in: tell the user to run `codex login`. Never handle the sign-in yourself.
- Anything else: show the user the error text. Never write the review yourself in its place.
