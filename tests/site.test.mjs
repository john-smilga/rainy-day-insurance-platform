// Runs the checks against a site that is live: SITE=staging node --test tests/site.test.mjs
// With COMMIT, the page must also name that commit. With SIGN_IN=true, the sign-in must work too.

import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { siteChecks } from "../infra/scripts/site.mjs";

const { SITE, COMMIT, SIGN_IN, GITHUB_ACTIONS } = process.env;
const allowed = GITHUB_ACTIONS === "true" ? ["staging"] : ["staging", "production"];

if (!allowed.includes(SITE) && !/^pr-[1-9][0-9]{0,4}$/.test(SITE)) throw new Error(`SITE must be one of: ${allowed.join(", ")}, or a preview such as pr-25.`);
if (COMMIT !== undefined && !/^[0-9a-f]{40}$/.test(COMMIT)) throw new Error("COMMIT must be the full id of a commit.");
if (SIGN_IN !== undefined && SIGN_IN !== "true") throw new Error("SIGN_IN may only be true, or not be set.");

for (const { name, run } of siteChecks(SITE, { fetch, sleep }, { commit: COMMIT, signIn: SIGN_IN === "true" })) test(`${SITE}: ${name}`, run);
