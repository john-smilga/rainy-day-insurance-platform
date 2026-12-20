import { describe, expect, it } from "vitest";
import { readAuthMode } from "./settings.js";

const COGNITO = {
  COGNITO_USER_POOL_ID: "us-east-1_MadeUp",
  COGNITO_CLIENT_ID: "madeupclient",
  COGNITO_CLIENT_SECRET: "madeupclientsecret",
};
const FARGATE = { AWS_EXECUTION_ENV: "AWS_ECS_FARGATE" };

describe("readAuthMode", () => {
  it("turns Cognito on with every setting", () => {
    expect(readAuthMode({ ...COGNITO, ...FARGATE, NODE_ENV: "production" })).toEqual({
      kind: "cognito",
      settings: {
        userPoolId: COGNITO.COGNITO_USER_POOL_ID,
        clientId: COGNITO.COGNITO_CLIENT_ID,
        clientSecret: COGNITO.COGNITO_CLIENT_SECRET,
      },
    });
  });

  it.each(Object.keys(COGNITO))("stops the API when %s alone is missing", (name) => {
    expect(() => readAuthMode({ ...COGNITO, [name]: undefined })).toThrow(/all of COGNITO_USER_POOL_ID/);
  });

  it.each([
    ["COGNITO_USER_POOL_ID", "eu-west-1_MadeUp"],
    ["COGNITO_CLIENT_ID", "made up"],
    ["COGNITO_CLIENT_SECRET", ""],
    ["COGNITO_CLIENT_SECRET", "made up"],
  ])("refuses %s with a wrong value, without showing it", (name, value) => {
    expect(() => readAuthMode({ ...COGNITO, [name]: value })).toThrow(`${name} is missing or not valid.`);
    try {
      readAuthMode({ ...COGNITO, [name]: value });
    } catch (error) {
      expect(String(error)).not.toContain(COGNITO.COGNITO_CLIENT_SECRET);
    }
  });

  it("uses the local stand-in only on a computer in development", () => {
    expect(readAuthMode({})).toEqual({ kind: "local" });
    expect(readAuthMode({ NODE_ENV: "development" })).toEqual({ kind: "local" });
  });

  it.each([
    ["the image", { NODE_ENV: "production" }],
    ["tests", { NODE_ENV: "test" }],
    ["AWS", FARGATE],
    ["AWS in development", { ...FARGATE, NODE_ENV: "development" }],
  ])("refuses the local stand-in in %s, and has no sign-in there", (_name, env) => {
    expect(readAuthMode(env)).toEqual({ kind: "off" });
  });
});
