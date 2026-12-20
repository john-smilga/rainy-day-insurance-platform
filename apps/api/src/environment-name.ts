/** Set everywhere but on production, so an answer shows where it comes from. A preview has the number of its pull request. */
export type EnvironmentName = "staging" | `pr-${number}`;

const isPreview = (name: string): name is `pr-${number}` => /^pr-[1-9]\d{0,4}$/.test(name);

export function readEnvironmentName(env: NodeJS.ProcessEnv): EnvironmentName | undefined {
  const name = env.ENVIRONMENT_NAME;
  if (name === undefined || name === "staging" || isPreview(name)) return name;
  throw new Error("ENVIRONMENT_NAME may only be staging or the name of a preview, or not be set.");
}
