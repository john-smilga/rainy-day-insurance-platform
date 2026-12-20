/** What the program gets: the pull request, and what Terraform wrote down about staging in infra/previews.tf. */
export type PreviewInput = {
  number: number;
  image: string;
  /** No container runs while the database is made, then one. */
  containers: 0 | 1;
  settings: StagingSettings;
};

type Container = { name: string; environment: { name: string; value: string }[] } & Record<string, unknown>;

export type StagingSettings = {
  cluster: string;
  container: Container;
  cpu: string;
  executionRoleArn: string;
  family: string;
  listenerArn: string;
  memory: string;
  securityGroupId: string;
  subnetIds: string[];
  taskRoleArn: string;
  vpcId: string;
};

const TEXTS = ["cluster", "cpu", "executionRoleArn", "family", "listenerArn", "memory", "securityGroupId", "taskRoleArn", "vpcId"] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isContainer(value: unknown): value is Container {
  if (!isObject(value) || !isText(value.name) || !Array.isArray(value.environment)) return false;
  return value.environment.every((item) => isObject(item) && isText(item.name) && typeof item.value === "string");
}

function readSettings(value: unknown): StagingSettings {
  if (!isObject(value)) throw new Error("The settings of staging are missing.");
  const texts = Object.fromEntries(
    TEXTS.map((name) => {
      const text = value[name];
      if (!isText(text)) throw new Error(`The settings of staging have no ${name}.`);
      return [name, text];
    }),
  ) as Record<(typeof TEXTS)[number], string>;
  const { container, subnetIds } = value;
  if (!isContainer(container)) throw new Error("The settings of staging have no container.");
  if (!Array.isArray(subnetIds) || subnetIds.length === 0 || !subnetIds.every(isText)) throw new Error("The settings of staging have no subnetIds.");
  return { ...texts, container, subnetIds };
}

/** Reads the text in PREVIEW_INPUT. The messages never repeat a value, because the log on GitHub is public. */
export function readInput(text: string | undefined): PreviewInput {
  let value: unknown;
  try {
    value = JSON.parse(text ?? "");
  } catch {
    throw new Error("PREVIEW_INPUT is not JSON.");
  }
  if (!isObject(value)) throw new Error("PREVIEW_INPUT is not an object.");
  const { number, image, containers } = value;
  // The number is also the place of the rule on the load balancer, and 50000 is taken.
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number >= 50_000) {
    throw new Error("PREVIEW_INPUT has no number of a pull request.");
  }
  if (!isText(image)) throw new Error("PREVIEW_INPUT has no image.");
  if (containers !== 0 && containers !== 1) throw new Error("PREVIEW_INPUT must ask for no or one container.");
  return { number, image, containers, settings: readSettings(value.settings) };
}

/** Pulumi removes a preview by the name of its stack, so nothing of another preview may be in it. */
export function checkStack(stack: string, { number }: PreviewInput): void {
  if (stack !== `pr-${number}`) throw new Error("The stack does not belong to this pull request.");
}
