/** How the API reaches its database. On AWS the password is read from Secrets Manager for each connection. */
export type DatabaseConfig =
  | { kind: "aws"; host: string; database: string; user: string; secretArn: string }
  | { kind: "local"; host: string; port: number; database: string; user: string; password: string };

type Environment = Record<string, string | undefined>;

// The database from compose.yaml. The passwords are made up and protect nothing.
const LOCAL_URL = "postgres://rainy_day_api:rainy_day_api@127.0.0.1:5433/rainy_day";
const LOCAL_MAIN_URL = "postgres://rainy_day:rainy_day@127.0.0.1:5433/rainy_day";

// A local address uses no encryption, so it may only lead to the same computer or its Docker network.
const LOCAL_HOSTS = ["127.0.0.1", "localhost"];
// The name from compose.yaml, for the API in a container next to it. Elsewhere it could be another machine.
const DOCKER_HOST = "database";

// Parts between dots, each of up to 63 letters, digits and inner hyphens.
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

const PLAIN_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

const AWS_VALUES = {
  DATABASE_HOST: HOST_NAME,
  DATABASE_NAME: PLAIN_NAME,
  DATABASE_USER: PLAIN_NAME,
  DATABASE_SECRET_ARN: /^arn:aws:secretsmanager:us-east-1:\d{12}:secret:[\w/+=.@!-]+$/,
} as const;

/** The value when it has the expected form. An error names the variable and never shows the value. */
function readAwsValue(env: Environment, name: keyof typeof AWS_VALUES): string {
  const value = env[name] ?? "";
  if (!AWS_VALUES[name].test(value)) throw new Error(`${name} is missing or not valid.`);
  return value;
}

/** Takes the address apart, so the database driver gets exactly the parts that were checked here. */
function readLocalUrl(value: string, inDocker: boolean): DatabaseConfig {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url === undefined ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !(LOCAL_HOSTS.includes(url.hostname) || (inDocker && url.hostname === DOCKER_HOST)) ||
    url.port === "0" ||
    !PLAIN_NAME.test(url.pathname.slice(1)) ||
    !PLAIN_NAME.test(url.username) ||
    !/^[\w.~-]+$/.test(url.password) ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("DATABASE_URL must be a PostgreSQL address on this computer, with a plain user and password and no options.");
  }
  return {
    kind: "local",
    host: url.hostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: url.username,
    password: url.password,
  };
}

/** Whether the API runs in a container on ECS. AWS sets this itself, so a computer never looks like it. */
export function runsOnAws(env: Environment): boolean {
  return env.AWS_EXECUTION_ENV?.startsWith("AWS_ECS_") ?? false;
}

function read(env: Environment, localUrl: string): DatabaseConfig {
  const onAws = runsOnAws(env);
  const hasAwsValue = Object.keys(AWS_VALUES).some((name) => env[name] !== undefined);

  if (env.DATABASE_URL !== undefined) {
    if (onAws || hasAwsValue) throw new Error("DATABASE_URL is only for a local database, not for AWS.");
    return readLocalUrl(env.DATABASE_URL, env.DATABASE_IN_DOCKER === "true");
  }
  if (!onAws && !hasAwsValue && env.NODE_ENV !== "production") return readLocalUrl(localUrl, false);

  return {
    kind: "aws",
    host: readAwsValue(env, "DATABASE_HOST"),
    database: readAwsValue(env, "DATABASE_NAME"),
    user: readAwsValue(env, "DATABASE_USER"),
    secretArn: readAwsValue(env, "DATABASE_SECRET_ARN"),
  };
}

/** Reads the settings once at the start, so a wrong one stops the API before it takes over from the old version. */
export function readDatabaseConfig(env: Environment): DatabaseConfig {
  return read(env, LOCAL_URL);
}

/** The same database with its main user, who may change tables. Only migrations use it. */
export function readMainDatabaseConfig(env: Environment): DatabaseConfig {
  const main = { DATABASE_URL: env.MAIN_DATABASE_URL, DATABASE_USER: env.MAIN_DATABASE_USER, DATABASE_SECRET_ARN: env.MAIN_DATABASE_SECRET_ARN };
  return read({ ...env, ...main }, LOCAL_MAIN_URL);
}
