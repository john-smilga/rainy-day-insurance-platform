import assert from "node:assert/strict";
import { test } from "node:test";
import { ageOf, costByEnvironment, describeEnvironments, environmentOfService, thisMonth } from "./cost.mjs";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-03-05T12:00:00Z");
const group = (environment, number, amount) => ({ Keys: [`Environment$${environment}`, `PullRequest$${number}`], Metrics: { UnblendedCost: { Amount: String(amount) } } });

function fakeAccount({ services, groups, onGitHub = false, cluster = true }) {
  const asked = [];
  const run = (_program, args) => {
    asked.push(args);
    if (args[1] === "list-services" && !cluster) throw new Error("An error occurred (ClusterNotFoundException)");
    if (args[1] === "list-services") return JSON.stringify({ serviceArns: services.map(({ serviceName }) => `arn:made-up:service/rainy-day/${serviceName}`) });
    if (args[1] === "describe-services") return JSON.stringify({ services: services.filter(({ serviceName }) => args.includes(serviceName)) });
    if (args[1] === "get-cost-and-usage") return JSON.stringify({ ResultsByTime: [{ Groups: groups }] });
    throw new Error(`unexpected: ${args.join(" ")}`);
  };
  return { asked, io: { onGitHub, run, now: () => NOW } };
}

test("finds the environment of a service, and nothing for other services", () => {
  assert.deepEqual(environmentOfService("rainy-day-api"), { name: "production", site: "https://rainydayplatform.com" });
  assert.deepEqual(environmentOfService("rainy-day-api-staging"), { name: "staging", site: "https://staging.rainydayplatform.com" });
  assert.deepEqual(environmentOfService("rainy-day-api-pr-27"), { name: "pr-27", site: "https://pr-27.preview.rainydayplatform.com" });
  assert.equal(environmentOfService("rainy-day-api-pr-0"), undefined);
  assert.equal(environmentOfService("something-else"), undefined);
});

test("says the age in the largest unit that fits", () => {
  assert.equal(ageOf(59_000), "0 minutes");
  assert.equal(ageOf(60_000), "1 minute");
  assert.equal(ageOf(119 * 60_000), "119 minutes");
  assert.equal(ageOf(5 * HOUR), "5 hours");
  assert.equal(ageOf(47 * HOUR), "47 hours");
  assert.equal(ageOf(72 * HOUR), "3 days");
});

test("asks for the month so far, today included", () => {
  assert.deepEqual(thisMonth(NOW), { Start: "2026-03-01", End: "2026-03-06" });
  assert.deepEqual(thisMonth(Date.parse("2026-12-31T23:00:00Z")), { Start: "2026-12-01", End: "2027-01-01" });
});

test("adds up the cost by environment, previews by number once AWS counts them", () => {
  const costs = costByEnvironment({ ResultsByTime: [{ Groups: [group("production", "", 3), group("preview", "", 0.5), group("preview", "27", 0.25), group("", "", 1)] }, { Groups: [group("production", "", 2)] }] });
  assert.deepEqual(Object.fromEntries(costs), { production: 5, previews: 0.5, "pr-27": 0.25, shared: 1 });
  assert.throws(() => costByEnvironment({ ResultsByTime: [{ Groups: [group("staging", "", "lots")] }] }), /not a number/);
});

test("lists what runs with its age, what was removed with its cost, and the sum", () => {
  const services = [
    { serviceName: "rainy-day-api-pr-27", status: "ACTIVE", runningCount: 0, createdAt: "2026-03-05T11:30:00Z" },
    { serviceName: "rainy-day-api", status: "ACTIVE", runningCount: 1, createdAt: "2026-03-02T12:00:00Z" },
    { serviceName: "rainy-day-api-staging", status: "ACTIVE", runningCount: 1, createdAt: "2026-03-05T07:00:00Z" },
    { serviceName: "rainy-day-api-pr-9", status: "INACTIVE", createdAt: "2026-03-01T00:00:00Z" },
  ];
  const { io, asked } = fakeAccount({ services, groups: [group("production", "", 4), group("staging", "", 1.5), group("preview", "", 0.25), group("", "", 0.5)] });
  assert.deepEqual(describeEnvironments(io), [
    "production: https://rainydayplatform.com, since 2026-03-02 12:00 UTC (3 days), $4.00 this month",
    "staging: https://staging.rainydayplatform.com, since 2026-03-05 07:00 UTC (5 hours), $1.50 this month",
    "pr-27: https://pr-27.preview.rainydayplatform.com, no container running, since 2026-03-05 11:30 UTC (30 minutes), no cost of its own counted yet this month",
    "previews without a pull request number: $0.25 this month",
    "shared or not allocated: $0.50 this month",
    "everything that carries the tag Project: $6.25 this month",
    "AWS counts the cost a day or more late, and only since the tag was switched on for the bill.",
  ]);
  const question = asked.find((args) => args[1] === "get-cost-and-usage");
  assert.deepEqual(JSON.parse(question[question.indexOf("--filter") + 1]), { Tags: { Key: "Project", Values: ["rainy-day-insurance-platform"] } });
  assert.ok(question.includes("Type=TAG,Key=Environment") && question.includes("Type=TAG,Key=PullRequest"));
});

test("asks about at most ten services at a time", () => {
  const services = Array.from({ length: 12 }, (_, index) => ({ serviceName: `rainy-day-api-pr-${index + 1}`, status: "ACTIVE", createdAt: "2026-03-05T11:00:00Z" }));
  const { io, asked } = fakeAccount({ services, groups: [] });
  assert.equal(describeEnvironments(io).length, 15);
  assert.deepEqual(asked.filter((args) => args[1] === "describe-services").map((args) => args.filter((word) => word.startsWith("rainy-day-api-pr-")).length), [10, 2]);
});

test("runs only on a computer", () => {
  assert.throws(() => describeEnvironments(fakeAccount({ services: [], groups: [], onGitHub: true }).io), /only on a computer/);
});

test("still shows the cost of the month after everything was destroyed", () => {
  const { io } = fakeAccount({ services: [], groups: [group("production", "", 2)], cluster: false });
  assert.equal(describeEnvironments(io)[0], "production: no API running, $2.00 this month");
});

test("a preview with its own cost shows it, and a removed one keeps it", () => {
  const services = [{ serviceName: "rainy-day-api-pr-30", status: "ACTIVE", runningCount: 1, createdAt: "2026-03-05T10:00:00Z" }];
  const { io } = fakeAccount({ services, groups: [group("preview", "30", 0.1), group("preview", "29", 0.2)] });
  assert.deepEqual(describeEnvironments(io).slice(0, 2), [
    "pr-29: no API running, $0.20 this month",
    "pr-30: https://pr-30.preview.rainydayplatform.com, since 2026-03-05 10:00 UTC (2 hours), $0.10 this month",
  ]);
});
