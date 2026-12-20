import { describe, expect, it } from "vitest";
import { SignInRefused } from "./identity.js";
import { createLocalCognito, LOCAL_PASSWORD, MADE_UP_PEOPLE } from "./local-cognito.js";
import { readUser } from "./session.js";
import { createTokenChecks } from "./token-checks.js";

describe("the local stand-in", () => {
  it("refuses to start on AWS", () => {
    expect(() => createLocalCognito({ AWS_EXECUTION_ENV: "AWS_ECS_FARGATE" })).toThrow("never runs on AWS");
  });

  it("signs in each made-up person with tokens that pass the same checks as Cognito's", async () => {
    const local = createLocalCognito({});
    const checks = createTokenChecks(local.pool, local.keys);
    for (const person of MADE_UP_PEOPLE) {
      const tokens = await local.provider.signIn(person.email, LOCAL_PASSWORD);
      expect(await readUser(checks, tokens.accessToken, tokens.idToken)).toEqual({ sub: `local-${person.key}`, name: person.name, email: person.email });
    }
  });

  it.each([
    ["a wrong password", "jordan@example.com", "made-up-wrong"],
    ["an unknown person", "nobody@example.com", LOCAL_PASSWORD],
  ])("refuses %s", async (_name, email, password) => {
    await expect(createLocalCognito({}).provider.signIn(email, password)).rejects.toThrow(SignInRefused);
  });

  it("refreshes only for the person of the token, and not after a revocation", async () => {
    const { provider } = createLocalCognito({});
    const { refreshToken } = await provider.signIn("jordan@example.com", LOCAL_PASSWORD);
    await expect(provider.refresh(refreshToken, "local-riley")).rejects.toThrow(SignInRefused);
    expect((await provider.refresh(refreshToken, "local-jordan")).expiresIn).toBe(900);
    await provider.revoke(refreshToken);
    await expect(provider.refresh(refreshToken, "local-jordan")).rejects.toThrow(SignInRefused);
  });
});
