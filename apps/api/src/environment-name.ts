/** Set on staging only, so an answer shows that it does not come from production. */
export type EnvironmentName = "staging";

export function readEnvironmentName(env: NodeJS.ProcessEnv): EnvironmentName | undefined {
  const name = env.ENVIRONMENT_NAME;
  if (name === undefined || name === "staging") return name;
  throw new Error("ENVIRONMENT_NAME may only be staging, or not be set.");
}
