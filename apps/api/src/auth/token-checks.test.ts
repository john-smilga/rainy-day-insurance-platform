import { describe, expect, it, vi } from "vitest";
import { createLocalCognito, LOCAL_PASSWORD } from "./local-cognito.js";
import { TokenCheckUnavailable, createTokenChecks } from "./token-checks.js";

const SETTINGS = { userPoolId: "us-east-1_MadeUp", clientId: "madeupclient" };
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${SETTINGS.userPoolId}`;
const exp = Math.floor(Date.now() / 1000) + 3600;
// Unsigned is enough: the keys are looked up before the signature is checked.
const unsigned = (payload: object) => `${part({ alg: "RS256", kid: "made-up-key", typ: "JWT" })}.${part(payload)}.AAAA`;

describe("createTokenChecks", () => {
  it("downloads the keys of the user pool once for both kinds of token", async () => {
    const fetcher = { fetch: vi.fn(async () => new TextEncoder().encode(JSON.stringify({ keys: [] })).buffer) };
    const checks = createTokenChecks(SETTINGS, { fetcher });
    await expect(checks.access(unsigned({ sub: "s", iss: ISSUER, client_id: SETTINGS.clientId, token_use: "access", exp }))).rejects.toThrow();
    await expect(checks.id(unsigned({ sub: "s", iss: ISSUER, aud: SETTINGS.clientId, token_use: "id", exp }))).rejects.toThrow();
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });

  it("says the keys are unavailable when they cannot be downloaded", async () => {
    const fetcher = { fetch: () => Promise.reject(new Error("made-up outage")) };
    const checks = createTokenChecks(SETTINGS, { fetcher });
    await expect(checks.access(unsigned({ sub: "s", iss: ISSUER, client_id: SETTINGS.clientId, token_use: "access", exp }))).rejects.toThrow(TokenCheckUnavailable);
  });
});

describe("real tokens of the local stand-in", () => {
  const signedIn = async () => {
    const local = createLocalCognito({});
    return { local, tokens: await local.provider.signIn("jordan@example.com", LOCAL_PASSWORD) };
  };
  /** Refused for something about the token, not because the keys were out of reach. */
  const refused = async (check: Promise<unknown>) => {
    const error: unknown = await check.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TokenCheckUnavailable);
  };

  it("accepts each token as what it is", async () => {
    const { local, tokens } = await signedIn();
    const checks = createTokenChecks(local.pool, local.keys);
    expect((await checks.access(tokens.accessToken)).sub).toBe("local-jordan");
    expect((await checks.id(tokens.idToken)).email).toBe("jordan@example.com");
  });

  it("refuses tokens made for another client", async () => {
    const { local, tokens } = await signedIn();
    const checks = createTokenChecks({ ...local.pool, clientId: "anotherclient" }, local.keys);
    await refused(checks.access(tokens.accessToken));
    await refused(checks.id(tokens.idToken));
  });

  it("refuses an access token where the ID token belongs, and the reverse", async () => {
    const { local, tokens } = await signedIn();
    const checks = createTokenChecks(local.pool, local.keys);
    await refused(checks.id(tokens.accessToken));
    await refused(checks.access(tokens.idToken));
  });
});
