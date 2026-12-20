import { runsOnAws } from "../database-config.js";

/** What the API needs to sign people in with Cognito. The secret comes from Secrets Manager through ECS. */
export type CognitoSettings = {
  userPoolId: string;
  clientId: string;
  clientSecret: string;
};

/** Cognito on AWS, the local stand-in on a computer, or no sign-in at all, as on a preview. */
export type AuthMode = { kind: "cognito"; settings: CognitoSettings } | { kind: "local" } | { kind: "off" };

type Environment = Record<string, string | undefined>;

const SETTINGS = {
  COGNITO_USER_POOL_ID: /^us-east-1_[A-Za-z0-9]{1,32}$/,
  COGNITO_CLIENT_ID: /^[a-z0-9]{1,128}$/,
  COGNITO_CLIENT_SECRET: /^[\w+]{1,128}$/,
} as const;

type SettingName = keyof typeof SETTINGS;
const NAMES = Object.keys(SETTINGS) as SettingName[];

/** The value when it has the expected form. An error names the variable and never shows the value. */
function readValue(env: Environment, name: SettingName): string {
  const value = env[name] ?? "";
  if (!SETTINGS[name].test(value)) throw new Error(`${name} is missing or not valid.`);
  return value;
}

/**
 * Reads the settings once at the start. All of them turn Cognito on and none of them turn it off; a mix stops the API,
 * because it would mean a setting was lost on the way. The local stand-in is only for `pnpm dev`: never on AWS, and
 * never in the image, which has NODE_ENV=production.
 */
export function readAuthMode(env: Environment): AuthMode {
  const given = NAMES.filter((name) => env[name] !== undefined);
  if (given.length === 0) {
    const development = env.NODE_ENV === undefined || env.NODE_ENV === "development";
    return development && !runsOnAws(env) ? { kind: "local" } : { kind: "off" };
  }
  if (given.length < NAMES.length) throw new Error(`The sign-in needs all of ${NAMES.join(", ")}, or none of them.`);
  return {
    kind: "cognito",
    settings: {
      userPoolId: readValue(env, "COGNITO_USER_POOL_ID"),
      clientId: readValue(env, "COGNITO_CLIENT_ID"),
      clientSecret: readValue(env, "COGNITO_CLIENT_SECRET"),
    },
  };
}
