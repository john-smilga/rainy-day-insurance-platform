// What the API commands and the web app command share.

export const REGION = "us-east-1";

const POLL_MS = 5_000;

/** An error whose message holds nothing private, so it may appear in the public log on GitHub. */
export class PublicError extends Error {}

/** A program that failed. Its message holds what the program printed, its public message does not. */
export class CommandError extends Error {
  constructor(program, args, reason, printed = "") {
    super(`${program} ${args[0]} ${reason}. ${printed.trim()}`.trim());
    // For AWS, the second word is the action, and the code in brackets names the problem.
    const action = program === "aws" ? args.slice(0, 2).join(" ") : args[0];
    const code = program === "aws" ? /^\s*An error occurred \(([A-Za-z]{1,60})\)/m.exec(printed)?.[1] : undefined;
    this.publicMessage = `${program} ${action} ${reason}${code ? ` (${code})` : ""}.`;
  }
}

/** What may be printed about an error on GitHub, where everyone can read the log. */
export function publicMessage(error) {
  if (error instanceof PublicError) return error.message;
  if (error instanceof CommandError) return error.publicMessage;
  return "The command failed. The reason is not shown here, because this log is public.";
}

export function terraformOutput(io, name) {
  let reason = "The answer was empty.";
  try {
    const value = io.run("terraform", ["-chdir=infra", "output", "-raw", name]);
    if (value) return value;
  } catch (error) {
    reason = error.message;
  }
  throw new Error(
    `Terraform could not read "${name}". ${reason}\n` +
      "Check the AWS sign-in and run terraform -chdir=infra init. Apply only if this output is new.",
  );
}

export function refuseUncommitted(io, what) {
  if (io.run("git", ["status", "--porcelain"])) {
    throw new PublicError(`There are uncommitted changes. Commit them first, so ${what} matches a commit.`);
  }
}

/** The full id of the commit that is checked out. */
export function currentCommit(io) {
  const commit = io.run("git", ["rev-parse", "HEAD"]);
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new PublicError("Git did not say which commit this is.");
  return commit;
}

/** Calls `check` until it returns something, or fails with the message from `onTimeout`. */
export async function waitFor(io, timeoutMs, check, onTimeout) {
  const deadline = io.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (io.now() >= deadline) throw new PublicError(onTimeout());
    await io.sleep(POLL_MS);
  }
}
