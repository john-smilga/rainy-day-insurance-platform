import * as aws from "@pulumi/aws";
import type { PreviewInput } from "./input.js";

/** The environment of one pull request: its version of the API, a way to it and the container that runs it. */
export function createPreview({ number, image, containers, settings }: PreviewInput) {
  const name = `pr-${number}`;
  const host = `${name}.preview.rainydayplatform.com`;
  const { name: container, environment, ...rest } = settings.container;

  const provider = new aws.Provider("aws", {
    region: "us-east-1",
    defaultTags: { tags: { Project: "rainy-day-insurance-platform", Environment: "preview", PullRequest: String(number) } },
  });
  const options = { provider };

  // The container of staging, with another image, database and name.
  const own: Record<string, string> = { DATABASE_NAME: `pr_${number}`, ENVIRONMENT_NAME: name };
  const variables = [
    ...environment.filter((variable) => !(variable.name in own)),
    ...Object.entries(own).map(([key, value]) => ({ name: key, value })),
  ];
  const version = new aws.ecs.TaskDefinition(
    "version",
    {
      family: settings.family,
      requiresCompatibilities: ["FARGATE"],
      networkMode: "awsvpc",
      cpu: settings.cpu,
      memory: settings.memory,
      executionRoleArn: settings.executionRoleArn,
      taskRoleArn: settings.taskRoleArn,
      runtimePlatform: { operatingSystemFamily: "LINUX", cpuArchitecture: "ARM64" },
      containerDefinitions: JSON.stringify([{ ...rest, name: container, image, environment: variables }]),
      // AWS cannot limit the right to remove a version to previews. An old one costs nothing.
      skipDestroy: true,
    },
    options,
  );

  const targets = new aws.lb.TargetGroup(
    "targets",
    {
      name: `rainy-day-${name}`,
      targetType: "ip",
      protocol: "HTTP",
      port: 4000,
      vpcId: settings.vpcId,
      deregistrationDelay: 5,
      healthCheck: { path: "/health", matcher: "200", interval: 15, timeout: 5, healthyThreshold: 2, unhealthyThreshold: 3 },
    },
    options,
  );

  const rule = new aws.lb.ListenerRule(
    "rule",
    {
      listenerArn: settings.listenerArn,
      priority: number,
      conditions: [{ hostHeader: { values: [host] } }],
      actions: [{ type: "forward", targetGroupArn: targets.arn }],
    },
    options,
  );

  const service = new aws.ecs.Service(
    "service",
    {
      name: `rainy-day-api-${name}`,
      cluster: settings.cluster,
      taskDefinition: version.arn,
      launchType: "FARGATE",
      platformVersion: "1.4.0",
      desiredCount: containers,
      propagateTags: "SERVICE",
      waitForSteadyState: true,
      healthCheckGracePeriodSeconds: 30,
      networkConfiguration: { subnets: settings.subnetIds, securityGroups: [settings.securityGroupId], assignPublicIp: false },
      deploymentCircuitBreaker: { enable: true, rollback: false },
      loadBalancers: [{ targetGroupArn: targets.arn, containerName: container, containerPort: 4000 }],
    },
    // AWS accepts the service only when the load balancer already uses its target group.
    { ...options, dependsOn: [rule] },
  );

  return { version, targets, rule, service };
}
