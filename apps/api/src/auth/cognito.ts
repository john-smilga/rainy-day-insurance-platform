import { createHmac } from "node:crypto";
import {
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  type InitiateAuthCommandInput,
  type InitiateAuthCommandOutput,
  RevokeTokenCommand,
  type RevokeTokenCommandInput,
} from "@aws-sdk/client-cognito-identity-provider";
import { type IdentityProvider, isToken, SignInRefused, SignInUnavailable, type Tokens } from "./identity.js";
import type { CognitoSettings } from "./settings.js";

/** The two calls to Cognito, so tests can answer them without AWS. */
export type CognitoCalls = {
  initiateAuth(input: InitiateAuthCommandInput): Promise<InitiateAuthCommandOutput>;
  revokeToken(input: RevokeTokenCommandInput): Promise<unknown>;
};

export function createCognitoCalls(): CognitoCalls {
  const client = new CognitoIdentityProviderClient({
    region: "us-east-1",
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 2_000, requestTimeout: 5_000, throwOnRequestTimeout: true },
  });
  return {
    initiateAuth: (input) => client.send(new InitiateAuthCommand(input)),
    revokeToken: (input) => client.send(new RevokeTokenCommand(input)),
  };
}

/** Cognito's answers about the person, as opposed to faults of Cognito, the network or this client. */
const REFUSALS = new Set(["NotAuthorizedException", "UserNotFoundException", "UserNotConfirmedException", "PasswordResetRequiredException"]);

/** Cognito also says NotAuthorizedException when it does not accept this client or its secret hash. */
const CLIENT_FAULT = /secret hash|client/i;

/** The name of the error decides, and its message only to tell a fault of this client. The message is never kept. */
function sorted(error: unknown): Error {
  if (typeof error !== "object" || error === null) return new SignInUnavailable("Cognito did not answer properly.");
  const name = "name" in error ? error.name : undefined;
  const message = "message" in error ? error.message : undefined;
  if (typeof name !== "string" || !REFUSALS.has(name)) return new SignInUnavailable("Cognito did not answer properly.");
  if (name === "NotAuthorizedException" && typeof message === "string" && CLIENT_FAULT.test(message)) {
    return new SignInUnavailable("Cognito did not accept this client.");
  }
  return new SignInRefused("Cognito refused.");
}

/** Cognito asks a client with a secret to prove it on every call: a hash of the user name and the client id. */
export function secretHash({ clientId, clientSecret }: CognitoSettings, userName: string): string {
  return createHmac("sha256", clientSecret).update(`${userName}${clientId}`).digest("base64");
}

type Result = NonNullable<InitiateAuthCommandOutput["AuthenticationResult"]>;

function tokensOf(result: Result | undefined): Tokens {
  const { AccessToken, IdToken, ExpiresIn, TokenType } = result ?? {};
  if (!isToken(AccessToken) || !isToken(IdToken) || TokenType !== "Bearer") throw new SignInUnavailable("Cognito gave no tokens.");
  if (ExpiresIn === undefined || !Number.isInteger(ExpiresIn) || ExpiresIn < 60 || ExpiresIn > 86_400) {
    throw new SignInUnavailable("Cognito gave tokens without a lifetime.");
  }
  return { accessToken: AccessToken, idToken: IdToken, expiresIn: ExpiresIn };
}

/** Signs people in with their email and password through the API, so Cognito's own pages are never used. */
export function createCognitoProvider(settings: CognitoSettings, calls: CognitoCalls = createCognitoCalls()): IdentityProvider {
  const ask = async (parameters: Record<string, string>, flow: "USER_PASSWORD_AUTH" | "REFRESH_TOKEN_AUTH") => {
    let answer: InitiateAuthCommandOutput;
    try {
      answer = await calls.initiateAuth({ AuthFlow: flow, ClientId: settings.clientId, AuthParameters: parameters });
    } catch (error) {
      throw sorted(error);
    }
    // A new password, a second factor or anything else Cognito asks for is more than this sign-in offers.
    if (answer.ChallengeName !== undefined) throw new SignInRefused("Cognito asked for more.");
    return answer.AuthenticationResult;
  };

  return {
    async signIn(email, password) {
      const result = await ask({ USERNAME: email, PASSWORD: password, SECRET_HASH: secretHash(settings, email) }, "USER_PASSWORD_AUTH");
      const refreshToken = result?.RefreshToken;
      if (!isToken(refreshToken)) throw new SignInUnavailable("Cognito gave no refresh token.");
      return { ...tokensOf(result), refreshToken };
    },

    async refresh(refreshToken, sub) {
      return tokensOf(await ask({ REFRESH_TOKEN: refreshToken, SECRET_HASH: secretHash(settings, sub) }, "REFRESH_TOKEN_AUTH"));
    },

    async revoke(refreshToken) {
      try {
        await calls.revokeToken({ Token: refreshToken, ClientId: settings.clientId, ClientSecret: settings.clientSecret });
      } catch (error) {
        throw sorted(error);
      }
    },
  };
}
