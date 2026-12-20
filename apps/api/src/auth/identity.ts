/** What a sign-in or a refresh gives. A refresh gives no new refresh token. */
export type Tokens = { accessToken: string; idToken: string; expiresIn: number };
export type SignInTokens = Tokens & { refreshToken: string };

/** The email and password are wrong, or the refresh token is no longer good. Nothing more is said. */
export class SignInRefused extends Error {}

/** The sign-in service could not be asked, or did not answer properly. */
export class SignInUnavailable extends Error {}

/** Cognito on AWS, or the local stand-in. Each method fails with one of the two errors above. */
export type IdentityProvider = {
  signIn(email: string, password: string): Promise<SignInTokens>;
  /** `sub` is the person the refresh token belongs to, which Cognito needs for the secret hash. */
  refresh(refreshToken: string, sub: string): Promise<Tokens>;
  revoke(refreshToken: string): Promise<void>;
};

/** A token as Cognito writes it: base64url parts with dots. Anything else is never sent on. */
const TOKEN = /^[\w.-]{1,4000}$/;
export const isToken = (value: unknown): value is string => typeof value === "string" && TOKEN.test(value);
