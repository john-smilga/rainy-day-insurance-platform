import * as pulumi from "@pulumi/pulumi";
import { beforeAll, expect, test } from "vitest";
import { example } from "./example.js";

type Made = { type: string; inputs: Record<string, unknown> };
const made: Made[] = [];

// Pulumi then asks these functions instead of AWS.
await pulumi.runtime.setMocks({
  newResource: ({ type, name, inputs }) => {
    made.push({ type, inputs });
    return { id: `${name}-id`, state: { ...inputs, arn: `${name}-arn` } };
  },
  call: ({ inputs }) => inputs,
});

const { createPreview } = await import("./preview.js");
const inputsOf = (type: string) => made.find((item) => item.type === type)?.inputs;

beforeAll(async () => {
  const { service } = createPreview(example);
  await new Promise((resolve) => service.id.apply(resolve));
});

test("carries the tags that the role on GitHub is limited to", () => {
  const tags = inputsOf("pulumi:providers:aws")?.defaultTags;
  expect(typeof tags === "string" ? JSON.parse(tags) : tags).toEqual({
    tags: { Project: "rainy-day-insurance-platform", Environment: "preview", PullRequest: "25" },
  });
});

test("runs the container of staging with its own image, database and name", () => {
  const version = inputsOf("aws:ecs/taskDefinition:TaskDefinition");
  expect(version).toMatchObject({ family: "rainy-day-api-preview", skipDestroy: true, runtimePlatform: { cpuArchitecture: "ARM64" } });
  expect(JSON.parse(String(version?.containerDefinitions))).toEqual([
    {
      name: "api",
      image: "registry.example/previews:pr-25-abc",
      readonlyRootFilesystem: true,
      environment: [
        { name: "PORT", value: "4000" },
        { name: "DATABASE_NAME", value: "pr_25" },
        { name: "ENVIRONMENT_NAME", value: "pr-25" },
      ],
    },
  ]);
});

test("gets only the requests for its own address", () => {
  expect(inputsOf("aws:lb/listenerRule:ListenerRule")).toMatchObject({
    listenerArn: "listener",
    priority: 25,
    conditions: [{ hostHeader: { values: ["pr-25.preview.rainydayplatform.com"] } }],
    actions: [{ type: "forward", targetGroupArn: "targets-arn" }],
  });
  expect(inputsOf("aws:lb/targetGroup:TargetGroup")).toMatchObject({ name: "rainy-day-pr-25", targetType: "ip", healthCheck: { path: "/health" } });
});

test("runs one container without a public address, and waits for it", () => {
  expect(inputsOf("aws:ecs/service:Service")).toMatchObject({
    name: "rainy-day-api-pr-25",
    desiredCount: 1,
    waitForSteadyState: true,
    taskDefinition: "version-arn",
    networkConfiguration: { assignPublicIp: false, subnets: ["private-a", "private-b"], securityGroups: ["firewall"] },
  });
});

test("adds the rule before the service", () => {
  const order = made.map(({ type }) => type);
  expect(order.indexOf("aws:lb/listenerRule:ListenerRule")).toBeLessThan(order.indexOf("aws:ecs/service:Service"));
});
