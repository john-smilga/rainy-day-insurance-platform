// What the API commands and the web app command share.

export const REGION = "us-east-1";

const POLL_MS = 5_000;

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
    throw new Error(`There are uncommitted changes. Commit them first, so ${what} matches a commit.`);
  }
}

/** Calls `check` until it returns something, or fails with the message from `onTimeout`. */
export async function waitFor(io, timeoutMs, check, onTimeout) {
  const deadline = io.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (io.now() >= deadline) throw new Error(onTimeout());
    await io.sleep(POLL_MS);
  }
}
