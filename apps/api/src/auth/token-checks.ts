import { CognitoJwtVerifier } from "aws-jwt-verify";
import { FetchError, JwkValidationError, JwksValidationError, JwtBaseError } from "aws-jwt-verify/error";
import type { Fetcher } from "aws-jwt-verify/https";
import { type Jwks, SimpleJwksCache } from "aws-jwt-verify/jwk";
import type { CognitoSettings } from "./settings.js";

/** What a checked ID token tells about the person. */
export type IdClaims = { sub: string; name: unknown; email: unknown };

/** Each check fails with `TokenCheckUnavailable` when the keys of the user pool cannot be had, and otherwise for a wrong or expired token. */
export type TokenChecks = {
  access(token: string): Promise<{ sub: string }>;
  id(token: string): Promise<IdClaims>;
};

/** Cognito could not be asked, so nothing is known about the token. */
export class TokenCheckUnavailable extends Error {}

async function sorted<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    // The keys could not be downloaded, or the list or one key in it made no sense. Anything else from the library is
    // about the token itself.
    const keysAtFault = error instanceof FetchError || error instanceof JwksValidationError || error instanceof JwkValidationError;
    if (keysAtFault || !(error instanceof JwtBaseError)) {
      throw new TokenCheckUnavailable("The keys of the user pool are not available.");
    }
    throw error;
  }
}

/** Made-up keys, or a made-up way to download them, for tests. */
export type KeySource = { jwks?: Jwks; fetcher?: Fetcher };

/**
 * Checks signature, issuer, client, token use and expiry. The keys of the user pool are fetched once and kept in
 * memory.
 */
export function createTokenChecks({ userPoolId, clientId }: Pick<CognitoSettings, "userPoolId" | "clientId">, keys: KeySource = {}): TokenChecks {
  // One cache for both, so the keys are downloaded once.
  const cache = { jwksCache: new SimpleJwksCache(keys.fetcher ? { fetcher: keys.fetcher } : {}) };
  const access = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: "access" }, cache);
  const id = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: "id" }, cache);
  if (keys.jwks) {
    access.cacheJwks(keys.jwks);
    id.cacheJwks(keys.jwks);
  }
  return {
    access: (token) => sorted(async () => ({ sub: (await access.verify(token)).sub })),
    id: (token) =>
      sorted(async () => {
        const claims = await id.verify(token);
        return { sub: claims.sub, name: claims.name, email: claims.email };
      }),
  };
}
