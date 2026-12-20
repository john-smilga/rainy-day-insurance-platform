import type { PreviewInput } from "./input.js";

/** Made-up values for the tests. */
export const example: PreviewInput = {
  number: 25,
  image: "registry.example/previews:pr-25-abc",
  containers: 1,
  settings: {
    cluster: "cluster",
    container: {
      name: "api",
      image: "registry.example/api:set-by-release",
      readonlyRootFilesystem: true,
      environment: [
        { name: "PORT", value: "4000" },
        { name: "DATABASE_NAME", value: "rainy_day" },
        { name: "ENVIRONMENT_NAME", value: "staging" },
      ],
    },
    cpu: "256",
    executionRoleArn: "execution",
    family: "rainy-day-api-preview",
    listenerArn: "listener",
    memory: "512",
    securityGroupId: "firewall",
    subnetIds: ["private-a", "private-b"],
    taskRoleArn: "task",
    vpcId: "network",
  },
};
