import { createSign, generateKeyPairSync, type KeyObject, randomBytes, randomUUID } from "node:crypto";
import type { Jwks } from "aws-jwt-verify/jwk";
import { runsOnAws } from "../database-config.js";
import { type IdentityProvider, SignInRefused } from "./identity.js";
import type { KeySource } from "./token-checks.js";
import people from "./made-up-people.json" with { type: "json" };

/** The password of every made-up person on a computer. */
export const LOCAL_PASSWORD = "local";

/** Shaped like Cognito's, so the same checks accept them. Nothing here exists on AWS. */
export const LOCAL_POOL = { userPoolId: "us-east-1_LocalPool", clientId: "localclient" } as const;

const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${LOCAL_POOL.userPoolId}`;
const LIFETIME_SECONDS = 15 * 60;

export type MadeUpPerson = { key: string; name: string; email: string; organisationId: number; role: string };
export const MADE_UP_PEOPLE: readonly MadeUpPerson[] = people;

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token like Cognito's: RS256, with the id of the key in its header. */
function signToken(key: KeyObject, kid: string, payload: object): string {
  const data = `${part({ kid, alg: "RS256" })}.${part(payload)}`;
  return `${data}.${createSign("RSA-SHA256").update(data).sign(key, "base64url")}`;
}

/** What `pnpm dev` signs in with: a key made at the start, and the made-up people with the password "local". */
export type LocalCognito = { provider: IdentityProvider; keys: KeySource; pool: typeof LOCAL_POOL };

export function createLocalCognito(env: Record<string, string | undefined>, now: () => number = Date.now): LocalCognito {
  if (runsOnAws(env)) throw new Error("The local sign-in never runs on AWS.");

  const kid = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const jwks: Jwks = { keys: [{ kty: "RSA", alg: "RS256", use: "sig", kid, n: String(jwk.n), e: String(jwk.e) }] };

  // A fixed id for each person, so a session outlives a restart of the API in its name, if not in its key.
  const subOf = (person: MadeUpPerson) => `local-${person.key}`;
  const refreshTokens = new Map<string, string>();

  const tokensFor = (person: MadeUpPerson) => {
    const issuedAt = Math.floor(now() / 1000);
    const common = { sub: subOf(person), iss: ISSUER, iat: issuedAt, auth_time: issuedAt, exp: issuedAt + LIFETIME_SECONDS };
    return {
      accessToken: signToken(privateKey, kid, { ...common, client_id: LOCAL_POOL.clientId, token_use: "access", scope: "aws.cognito.signin.user.admin", username: subOf(person), jti: randomUUID() }),
      idToken: signToken(privateKey, kid, { ...common, aud: LOCAL_POOL.clientId, token_use: "id", "cognito:username": subOf(person), email: person.email, email_verified: true, name: person.name }),
      expiresIn: LIFETIME_SECONDS,
    };
  };

  const provider: IdentityProvider = {
    async signIn(email, password) {
      const person = MADE_UP_PEOPLE.find((item) => item.email === email);
      if (person === undefined || password !== LOCAL_PASSWORD) throw new SignInRefused("Wrong email or password.");
      const refreshToken = randomBytes(32).toString("base64url");
      refreshTokens.set(refreshToken, subOf(person));
      return { ...tokensFor(person), refreshToken };
    },
    async refresh(refreshToken, sub) {
      const person = MADE_UP_PEOPLE.find((item) => subOf(item) === sub);
      if (person === undefined || refreshTokens.get(refreshToken) !== sub) throw new SignInRefused("The refresh token is not good.");
      return tokensFor(person);
    },
    async revoke(refreshToken) {
      refreshTokens.delete(refreshToken);
    },
  };
  // The checks ask for the keys again when a token names another one, as after a restart. They get these, and never
  // go online.
  const fetcher = { fetch: async () => new TextEncoder().encode(JSON.stringify(jwks)).buffer };
  return { provider, keys: { jwks, fetcher }, pool: LOCAL_POOL };
}
