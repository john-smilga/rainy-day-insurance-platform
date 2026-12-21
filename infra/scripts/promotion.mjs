// The rules for what may reach production: the commit that staging tested, and never older code over newer code.

import { PublicError } from "./common.mjs";

/** The newest commit of main, or nothing when GitHub gives no answer. */
function newestMain(io) {
  try {
    const answer = io.run("git", ["ls-remote", "origin", "refs/heads/main"]);
    return /^([0-9a-f]{40})\s+refs\/heads\/main$/.exec(answer)?.[1];
  } catch {
    return undefined;
  }
}

function checkOnGitHub(io, commit) {
  const { commit: tested, attempt } = io.staging;
  if (!/^[0-9a-f]{40}$/.test(tested ?? "") || tested !== commit) {
    throw new PublicError("This is not the commit that staging tested. Nothing was released.");
  }
  // Retrying only the production job would reuse old answers, and could bring back a version someone went back from.
  if (!/^[1-9][0-9]*$/.test(attempt ?? "") || attempt !== io.attempt) {
    throw new PublicError("Staging ran in an earlier attempt. Start a new run of the workflow, so staging tests it again.");
  }
}

function checkOnComputer(io, commit, { name = "Production", otherwise = "" } = {}) {
  if (io.run("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") {
    throw new PublicError(`${name} takes only main. Switch to it first${otherwise}.`);
  }
  let newest = newestMain(io);
  if (!newest) {
    newest = io.run("git", ["rev-parse", "origin/main"]);
    io.log("GitHub gives no answer, so this compares with the main that this computer saw last.");
  }
  if (newest !== commit) throw new PublicError(`This is not the newest main. Pull it first${otherwise}.`);
}

/**
 * A release of staging from a computer takes only the newest main, as the workflow does, so older code with its older
 * migration program never runs against a newer database.
 */
export function checkStagingFromComputer(io, commit) {
  if (io.onGitHub) return;
  checkOnComputer(io, commit, { name: "Staging from a computer", otherwise: ", or start the workflow: gh workflow run release-api.yml --ref main" });
}

/** Stops unless this commit may go to production at all. */
export function checkPromotion(io, commit, { withoutStaging = false } = {}) {
  if (io.onGitHub) {
    if (withoutStaging) throw new PublicError("--without-staging works only on a person's computer.");
    checkOnGitHub(io, commit);
    return;
  }
  if (!withoutStaging) {
    throw new PublicError(
      "Production is released on GitHub, after staging and an approval. For an emergency see --without-staging in COMMANDS.md.",
    );
  }
  checkOnComputer(io, commit);
}

/** Stops when the new commit does not contain the one that is live. */
export function checkHistory(io, live, commit) {
  try {
    io.run("git", ["merge-base", "--is-ancestor", live, commit]);
  } catch {
    throw new PublicError(
      `${commit.slice(0, 12)} does not contain the live commit ${live.slice(0, 12)}, so it may be older. Nothing was released.`,
    );
  }
}

/** For when nobody knows which commit is live: only the newest main is certainly not older. */
export function checkNewest(io, commit) {
  if (newestMain(io) !== commit) {
    throw new PublicError("AWS does not say which commit is live, so only the newest main may go on. Start a new run.");
  }
}
