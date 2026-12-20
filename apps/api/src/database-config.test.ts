import { describe, expect, it } from "vitest";
import { readDatabaseConfig, readMainDatabaseConfig } from "./database-config.js";

const AWS = {
  DATABASE_HOST: "made-up.example.com",
  DATABASE_NAME: "rainy_day",
  DATABASE_USER: "made_up_user",
  DATABASE_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-0a1b2c3d-made-up-AbCdEf",
};
const LOCAL = { kind: "local", host: "localhost", port: 5432, database: "rainy_day", user: "someone", password: "made-up" };
const FARGATE = { AWS_EXECUTION_ENV: "AWS_ECS_FARGATE" };

describe("readDatabaseConfig", () => {
  it("reads the values from AWS", () => {
    expect(readDatabaseConfig({ ...AWS, ...FARGATE, NODE_ENV: "production" })).toEqual({
      kind: "aws",
      host: AWS.DATABASE_HOST,
      database: AWS.DATABASE_NAME,
      user: AWS.DATABASE_USER,
      secretArn: AWS.DATABASE_SECRET_ARN,
    });
  });

  it("uses the Docker database on a computer when nothing is set", () => {
    const config = readDatabaseConfig({});
    expect(config).toEqual({ ...LOCAL, host: "127.0.0.1", port: 5433, user: "rainy_day_api", password: "rainy_day_api" });
  });

  it("gives migrations the same database with the main user", () => {
    expect(readMainDatabaseConfig({})).toEqual({ ...LOCAL, host: "127.0.0.1", port: 5433, user: "rainy_day", password: "rainy_day" });
    const MAIN = { MAIN_DATABASE_USER: "made_up_main", MAIN_DATABASE_SECRET_ARN: `${AWS.DATABASE_SECRET_ARN}-main` };
    expect(readMainDatabaseConfig({ ...AWS, ...MAIN, ...FARGATE })).toEqual({
      kind: "aws",
      host: AWS.DATABASE_HOST,
      database: AWS.DATABASE_NAME,
      user: "made_up_main",
      secretArn: MAIN.MAIN_DATABASE_SECRET_ARN,
    });
    expect(() => readMainDatabaseConfig({ ...AWS, ...FARGATE })).toThrow("DATABASE_USER is missing");
  });

  it.each([
    ["postgres://someone:made-up@127.0.0.1:5433/rainy_day", { ...LOCAL, host: "127.0.0.1", port: 5433 }],
    ["postgresql://someone:made-up@localhost/rainy_day", LOCAL],
    [" postgres://someone:made-up@localhost/rainy_day ", LOCAL],
  ])("takes a local address apart: %s", (url, expected) => {
    expect(readDatabaseConfig({ DATABASE_URL: url, NODE_ENV: "production" })).toEqual(expected);
  });

  it("accepts the name of the Docker database only when told that it runs next to it", () => {
    const env = { DATABASE_URL: "postgres://someone:made-up@database:5432/rainy_day", NODE_ENV: "production" };
    expect(readDatabaseConfig({ ...env, DATABASE_IN_DOCKER: "true" })).toEqual({ ...LOCAL, host: "database" });
    expect(() => readDatabaseConfig(env)).toThrow("DATABASE_URL must be");
    expect(() => readDatabaseConfig({ ...env, DATABASE_IN_DOCKER: "" })).toThrow("DATABASE_URL must be");
  });

  it("accepts another local database on a computer", () => {
    const url = "postgres://someone:made-up@localhost:5999/other";
    expect(readDatabaseConfig({ DATABASE_URL: url })).toEqual({ ...LOCAL, port: 5999, database: "other" });
  });

  it.each([
    "",
    "made-up",
    "https://someone:made-up@localhost/rainy_day",
    "postgres://someone:made-up@localhost",
    "postgres://someone:made-up@localhost:0/rainy_day",
    "postgres://localhost/rainy_day",
    "postgres://someone@localhost/rainy_day",
    "postgres://someone:made%2Fup@localhost/rainy_day",
    "postgres://someone:made-up@secret.example.com/rainy_day",
    "postgres://someone:made-up@database:5432/rainy_day",
    "postgres://someone:made-up@localhost/rainy_day?host=secret.example.com",
    "postgres://someone:made-up@localhost/rainy_day#secret",
  ])("refuses another address without showing it: %s", (url) => {
    expect(() => readDatabaseConfig({ DATABASE_URL: url })).toThrow(
      "DATABASE_URL must be a PostgreSQL address on this computer, with a plain user and password and no options.",
    );
  });

  it.each([FARGATE, AWS, { DATABASE_HOST: AWS.DATABASE_HOST }])("refuses a local address together with AWS", (env) => {
    expect(() => readDatabaseConfig({ ...env, DATABASE_URL: "postgres://someone:made-up@localhost/rainy_day" })).toThrow(
      "only for a local",
    );
  });

  it.each([{ NODE_ENV: "production" }, FARGATE])("stops without any value where one is needed: %o", (env) => {
    expect(() => readDatabaseConfig(env)).toThrow("DATABASE_HOST is missing or not valid.");
  });

  it.each([
    ["DATABASE_HOST", ["", "  ", "made-up.example.com:5432", "postgres://made-up", "made-up.example.com/secret", "db..example.com", "db.-a.example.com", "db-.example.com", "example.com.", `${"a".repeat(64)}.example.com`]],
    ["DATABASE_NAME", ["", " ", "rainy-day", "rainy day"]],
    ["DATABASE_USER", ["", " ", "user;secret", "1user"]],
    [
      "DATABASE_SECRET_ARN",
      ["", " ", "made-up", "arn:aws:secretsmanager:eu-west-1:000000000000:secret:made-up", "arn:aws:s3:::made-up"],
    ],
  ])("refuses a missing or wrong %s without showing it", (name, values) => {
    for (const value of [undefined, ...values]) {
      expect(() => readDatabaseConfig({ ...AWS, [name]: value })).toThrow(new Error(`${name} is missing or not valid.`));
    }
  });
});
