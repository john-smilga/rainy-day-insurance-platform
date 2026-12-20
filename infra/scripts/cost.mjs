// Every environment with its age and what it cost this month. Only reads. Each question to Cost Explorer is charged.

import { PublicError, REGION } from "./common.mjs";
import { ENVIRONMENTS } from "./environments.mjs";

const CLUSTER = "rainy-day";
const PROJECT = "rainy-day-insurance-platform";

function aws(io, args) {
  return JSON.parse(io.run("aws", [...args, "--region", REGION, "--output", "json", "--no-cli-pager"]));
}

/** The environment of a service of the API, or nothing for a service that is not one. */
export function environmentOfService(service) {
  const known = Object.values(ENVIRONMENTS).find((environment) => environment.service === service);
  if (known) return { name: known.name, site: known.site };
  const number = /^rainy-day-api-pr-([1-9][0-9]{0,4})$/.exec(service)?.[1];
  return number ? { name: `pr-${number}`, site: `https://pr-${number}.preview.rainydayplatform.com` } : undefined;
}

/** Such as "3 days", "5 hours" or "12 minutes": the largest unit that is at least one. */
export function ageOf(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const [count, unit] = minutes >= 2 * 24 * 60 ? [Math.floor(minutes / 1440), "day"] : minutes >= 120 ? [Math.floor(minutes / 60), "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** The first day of this month and the day after today, as Cost Explorer wants them. */
export function thisMonth(now) {
  const today = new Date(now);
  const day = (date) => date.toISOString().slice(0, 10);
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1));
  return { Start: day(start), End: day(end) };
}

/**
 * Adds up the cost by environment. A preview has its own line once AWS counts by `PullRequest`, until then all of them
 * share one. What carries no environment is shared or not allocated.
 */
export function costByEnvironment(answer) {
  const costs = new Map();
  for (const period of answer.ResultsByTime ?? []) {
    for (const group of period.Groups ?? []) {
      const [environment = "", number = ""] = group.Keys.map((key) => key.slice(key.indexOf("$") + 1));
      const name = environment === "preview" ? (number ? `pr-${number}` : "previews") : environment || "shared";
      const amount = Number(group.Metrics?.UnblendedCost?.Amount);
      if (!Number.isFinite(amount)) throw new PublicError("Cost Explorer gave a cost that is not a number.");
      costs.set(name, (costs.get(name) ?? 0) + amount);
    }
  }
  return costs;
}

function listServices(io) {
  const names = [];
  let token;
  do {
    let page;
    try {
      page = aws(io, ["ecs", "list-services", "--cluster", CLUSTER, ...(token ? ["--next-token", token] : [])]);
    } catch (error) {
      // After "pnpm aws:down" nothing runs, but the month still has its cost.
      if (error.message.includes("ClusterNotFoundException")) return [];
      throw error;
    }
    names.push(...(page.serviceArns ?? []).map((arn) => arn.slice(arn.lastIndexOf("/") + 1)));
    token = page.nextToken;
  } while (token);
  const services = [];
  // AWS describes at most ten at a time.
  for (let at = 0; at < names.length; at += 10) {
    const page = aws(io, ["ecs", "describe-services", "--cluster", CLUSTER, "--services", ...names.slice(at, at + 10)]);
    services.push(...(page.services ?? []).filter((service) => service.status === "ACTIVE"));
  }
  return services;
}

function askCostExplorer(io) {
  const answers = [];
  let token;
  do {
    answers.push(
      aws(io, [
        ...["ce", "get-cost-and-usage", "--time-period", JSON.stringify(thisMonth(io.now())), "--granularity", "MONTHLY"],
        ...["--metrics", "UnblendedCost", "--filter", JSON.stringify({ Tags: { Key: "Project", Values: [PROJECT] } })],
        ...["--group-by", "Type=TAG,Key=Environment", "Type=TAG,Key=PullRequest", ...(token ? ["--next-page-token", token] : [])],
      ]),
    );
    token = answers.at(-1).NextPageToken;
  } while (token);
  return costByEnvironment({ ResultsByTime: answers.flatMap((answer) => answer.ResultsByTime ?? []) });
}

const ORDER = ["production", "staging"];
const rank = (name) => (ORDER.includes(name) ? ORDER.indexOf(name) : name.startsWith("pr-") ? 2 + Number(name.slice(3)) / 1e6 : 3);
const dollars = (amount) => `$${amount.toFixed(2)}`;

/** The lines of `pnpm aws:environments`. */
export function describeEnvironments(io) {
  if (io.onGitHub) throw new PublicError("This command runs only on a computer.");
  const now = io.now();
  const running = new Map();
  for (const service of listServices(io)) {
    const environment = environmentOfService(service.serviceName);
    if (environment) running.set(environment.name, { ...environment, since: Date.parse(service.createdAt), containers: service.runningCount ?? 0 });
  }
  const costs = askCostExplorer(io);
  const names = [...new Set([...running.keys(), ...costs.keys()])].filter((name) => name !== "shared").sort((a, b) => rank(a) - rank(b));
  const lines = names.map((name) => {
    const environment = running.get(name);
    const cost = costs.has(name) ? `${dollars(costs.get(name))} this month` : "no cost of its own counted yet this month";
    if (name === "previews") return `previews without a pull request number: ${cost}`;
    // The database of staging stays while its API is switched off, so only the API is known to be gone.
    if (!environment) return `${name}: no API running, ${cost}`;
    const since = new Date(environment.since).toISOString().slice(0, 16).replace("T", " ");
    // ECS keeps a service whose container stopped, or which waits for its database.
    const state = environment.containers > 0 ? "" : ", no container running";
    return `${name}: ${environment.site}${state}, since ${since} UTC (${ageOf(now - environment.since)}), ${cost}`;
  });
  const total = [...costs.values()].reduce((sum, amount) => sum + amount, 0);
  return [
    ...lines,
    `shared or not allocated: ${dollars(costs.get("shared") ?? 0)} this month`,
    `everything that carries the tag Project: ${dollars(total)} this month`,
    "AWS counts the cost a day or more late, and only since the tag was switched on for the bill.",
  ];
}
