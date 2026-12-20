import { createHmac } from "node:crypto";
import type { InitiateAuthCommandInput, InitiateAuthCommandOutput } from "@aws-sdk/client-cognito-identity-provider";
import { describe, expect, it, vi } from "vitest";
import { type CognitoCalls, createCognitoProvider } from "./cognito.js";
import { SignInRefused, SignInUnavailable } from "./identity.js";

const SETTINGS = { userPoolId: "us-east-1_MadeUp", clientId: "madeupclient", clientSecret: "madeupclientsecret" };
const RESULT = { AccessToken: "a.b.c", IdToken: "d.e.f", RefreshToken: "g.h.i.j.k", ExpiresIn: 3600, TokenType: "Bearer" };
const hashOf = (userName: string) => createHmac("sha256", SETTINGS.clientSecret).update(`${userName}${SETTINGS.clientId}`).digest("base64");
const failure = (name: string) => Object.assign(new Error(`made-up detail of ${name}`), { name });

function fakeCalls(answer: (input: InitiateAuthCommandInput) => Promise<Partial<InitiateAuthCommandOutput>>) {
  const initiateAuth = vi.fn(async (input: InitiateAuthCommandInput) => (await answer(input)) as InitiateAuthCommandOutput);
  const revokeToken = vi.fn(async () => ({}));
  const calls: CognitoCalls = { initiateAuth, revokeToken };
  return { calls, initiateAuth, revokeToken };
}

describe("the Cognito provider", () => {
  it("signs in with the password flow and the secret hash of the email", async () => {
    const { calls, initiateAuth } = fakeCalls(async () => ({ AuthenticationResult: RESULT }));
    const tokens = await createCognitoProvider(SETTINGS, calls).signIn("jordan@example.com", "made-up-password");
    expect(tokens).toEqual({ accessToken: "a.b.c", idToken: "d.e.f", refreshToken: "g.h.i.j.k", expiresIn: 3600 });
    expect(initiateAuth).toHaveBeenCalledWith({
      AuthFlow: "USER_PASSWORD_AUTH",
      ClientId: SETTINGS.clientId,
      AuthParameters: { USERNAME: "jordan@example.com", PASSWORD: "made-up-password", SECRET_HASH: hashOf("jordan@example.com") },
    });
  });

  it("refreshes with the secret hash of the person's id", async () => {
    const { calls, initiateAuth } = fakeCalls(async () => ({ AuthenticationResult: { ...RESULT, RefreshToken: undefined } }));
    expect(await createCognitoProvider(SETTINGS, calls).refresh("g.h.i.j.k", "made-up-sub")).toEqual({ accessToken: "a.b.c", idToken: "d.e.f", expiresIn: 3600 });
    expect(initiateAuth.mock.calls[0]?.[0]).toMatchObject({ AuthFlow: "REFRESH_TOKEN_AUTH", AuthParameters: { REFRESH_TOKEN: "g.h.i.j.k", SECRET_HASH: hashOf("made-up-sub") } });
  });

  it.each([
    ["a wrong password", () => Promise.reject(failure("NotAuthorizedException"))],
    ["an unknown person", () => Promise.reject(failure("UserNotFoundException"))],
    ["a challenge, such as a new password", async () => ({ ChallengeName: "NEW_PASSWORD_REQUIRED" as const, Session: "made-up" })],
  ])("refuses %s", async (_name, answer) => {
    const { calls } = fakeCalls(answer);
    await expect(createCognitoProvider(SETTINGS, calls).signIn("jordan@example.com", "made-up-password")).rejects.toThrow(SignInRefused);
  });

  it.each([
    ["a secret hash Cognito cannot verify", () => Promise.reject(Object.assign(new Error("Unable to verify secret hash for client made-up"), { name: "NotAuthorizedException" }))],
    ["a client Cognito does not accept", () => Promise.reject(Object.assign(new Error("Client made-up is not configured"), { name: "NotAuthorizedException" }))],
    ["too many requests", () => Promise.reject(failure("TooManyRequestsException"))],
    ["an internal error", () => Promise.reject(failure("InternalErrorException"))],
    ["a fault of this client", () => Promise.reject(failure("InvalidParameterException"))],
    ["no network", () => Promise.reject(new TypeError("made-up network"))],
    ["no tokens", async () => ({})],
    ["no refresh token", async () => ({ AuthenticationResult: { ...RESULT, RefreshToken: undefined } })],
    ["a token with other signs", async () => ({ AuthenticationResult: { ...RESULT, AccessToken: "a b c" } })],
  ])("is unavailable after %s, and keeps no detail", async (_name, answer) => {
    const { calls } = fakeCalls(answer);
    const error: unknown = await createCognitoProvider(SETTINGS, calls).signIn("jordan@example.com", "made-up-password").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SignInUnavailable);
    expect(String(error)).not.toContain("made-up");
  });

  it("revokes with the client's secret", async () => {
    const { calls, revokeToken } = fakeCalls(async () => ({}));
    await createCognitoProvider(SETTINGS, calls).revoke("g.h.i.j.k");
    expect(revokeToken).toHaveBeenCalledWith({ Token: "g.h.i.j.k", ClientId: SETTINGS.clientId, ClientSecret: SETTINGS.clientSecret });
  });
});
