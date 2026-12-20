// Runs the checks against a site that is live: SITE=staging node --test tests/site.test.mjs
// With COMMIT, the page must also name that commit.

import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { siteChecks } from "../infra/scripts/site.mjs";

const { SITE, COMMIT, GITHUB_ACTIONS } = process.env;
const allowed = GITHUB_ACTIONS === "true" ? ["staging"] : ["staging", "production"];

if (!allowed.includes(SITE) && !/^pr-[1-9][0-9]{0,4}$/.test(SITE)) throw new Error(`SITE must be one of: ${allowed.join(", ")}, or a preview such as pr-25.`);
if (COMMIT !== undefined && !/^[0-9a-f]{40}$/.test(COMMIT)) throw new Error("COMMIT must be the full id of a commit.");

for (const { name, run } of siteChecks(SITE, { fetch, sleep }, { commit: COMMIT })) test(`${SITE}: ${name}`, run);
