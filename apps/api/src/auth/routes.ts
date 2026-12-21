import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { logError } from "../database.js";
import { sendError } from "../errors.js";
import { log } from "../log.js";
import type { FindOrganisation, Membership } from "../organisations.js";
import { permissionsOf } from "../roles.js";
import { type AttemptLimiter, createAttemptLimiter } from "./attempts.js";
import { createCognitoProvider } from "./cognito.js";
import { type CookieKind, cookieSetup, REFRESH_SECONDS } from "./cookies.js";
import { type IdentityProvider, isToken, SignInRefused, type SignInTokens, type Tokens } from "./identity.js";
import { createLocalCognito } from "./local-cognito.js";
import { readUser, type User } from "./session.js";
import type { AuthMode } from "./settings.js";
import { createTokenChecks, type TokenChecks } from "./token-checks.js";

/** What a route does for a signed-in person. */
export type PersonHandler = (req: Request, res: Response, user: User) => Promise<void>;

/**
 * The handlers of /api/v1/auth. `requireCsrf` comes before every route that changes something, except the sign-in.
 * `withPerson` makes a route for signed-in people only, with the same checks of the cookies and tokens as `me`.
 */
export type AuthRoutes = {
  signIn: RequestHandler;
  me: RequestHandler;
  refresh: RequestHandler;
  signOut: RequestHandler;
  requireCsrf: RequestHandler;
  withPerson: (handler: PersonHandler) => RequestHandler;
};

export type AuthParts = {
  provider: IdentityProvider;
  checks: TokenChecks;
  /** True on AWS: HTTPS only, and `__Host-` names. */
  secureCookies: boolean;
  /** Tries per email. Cognito's own lockout after repeated wrong passwords is the second guard. */
  perEmail?: AttemptLimiter;
  now?: () => number;
  /** How long a sign-out waits for Cognito to revoke the refresh token before it ends anyway. */
  revokeLimitMs?: number;
  /** The organisation of a person, which `me` names. Without it, `me` names none. */
  findOrganisation?: FindOrganisation;
};

const WINDOW_MS = 15 * 60_000;
/** The `sub` of a Cognito user, such as a UUID. */
const PERSON = /^[\w-]{1,128}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}$/;

type SignIn = { email: string; password: string };

/** The body of a sign-in, when it has the expected shape. */
function readSignIn(body: unknown): SignIn | undefined {
  if (typeof body !== "object" || body === null || !("email" in body) || !("password" in body)) return undefined;
  const { email, password } = body;
  if (typeof email !== "string" || typeof password !== "string") return undefined;
  const address = email.trim().toLowerCase();
  if (!EMAIL.test(address) || password.length === 0 || password.length > 256) return undefined;
  return { email: address, password };
}

const done = (res: Response) => void res.status(204).end();
const signedOut = (res: Response) => sendError(res, "not_signed_in");
/** Cognito is out, so nobody can be signed in or out now. The web app offers no sign-in then. */
const unavailable = (res: Response) => sendError(res, "unavailable");

/** Answers about who is signed in must never be kept by the browser or CloudFront. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
};

export function createAuthRoutes({
  provider,
  checks,
  secureCookies,
  perEmail = createAttemptLimiter({ limit: 5, windowMs: WINDOW_MS }),
  now = Date.now,
  revokeLimitMs = 3_000,
  findOrganisation,
}: AuthParts): AuthRoutes {
  const cookies = cookieSetup(secureCookies);

  /** A cookie as text, or nothing. */
  const cookieOf = (req: Request, kind: CookieKind): string | undefined => {
    const all: unknown = req.cookies;
    const name = cookies.names[kind];
    if (typeof all !== "object" || all === null || !Object.hasOwn(all, name)) return undefined;
    const value: unknown = (all as Record<string, unknown>)[name];
    return typeof value === "string" && value !== "" ? value : undefined;
  };

  const keepTokens = (res: Response, tokens: Tokens) => {
    res.cookie(cookies.names.access, tokens.accessToken, cookies.options(tokens.expiresIn));
    res.cookie(cookies.names.id, tokens.idToken, cookies.options(tokens.expiresIn));
    const expiresAt = Math.floor(now() / 1000) + tokens.expiresIn;
    res.cookie(cookies.names.expires, String(expiresAt), cookies.options(tokens.expiresIn, true));
  };

  const startSession = (res: Response, tokens: SignInTokens, sub: string) => {
    keepTokens(res, tokens);
    res.cookie(cookies.names.refresh, tokens.refreshToken, cookies.options(REFRESH_SECONDS));
    res.cookie(cookies.names.person, sub, cookies.options(REFRESH_SECONDS));
    res.cookie(cookies.names.csrf, randomBytes(32).toString("base64url"), cookies.options(REFRESH_SECONDS, true));
  };

  const clearAll = (res: Response) => {
    for (const name of Object.values(cookies.names)) res.clearCookie(name, cookies.clearOptions());
  };

  /**
   * A session counts only with the cookies a sign-in sets for 30 days. Tokens alone, such as those of a refresh that
   * ended after a sign-out, count for nothing. The access and ID tokens may be missing, as when their cookies ran out.
   */
  const sessionOf = (req: Request) => {
    const [access, id, refresh, person, csrf] = (["access", "id", "refresh", "person", "csrf"] as const).map((kind) => cookieOf(req, kind));
    if (!isToken(refresh) || person === undefined || !PERSON.test(person) || csrf === undefined) return undefined;
    return { access, id, person };
  };

  /** Signed out, and whatever is left of a session goes. Nothing is cleared for a visitor who never had a cookie. */
  const endSession = (req: Request, res: Response) => {
    if (Object.values(cookies.names).some((name) => Object.hasOwn(req.cookies ?? {}, name))) clearAll(res);
    signedOut(res);
  };

  // Only the step and the kind of failure are logged, never what the person or Cognito sent.
  const logFailure = (event: string, error: unknown) =>
    log.warn({ event, reason: error instanceof Error ? error.constructor.name : "unknown" }, "sign-in step failed");

  const withPerson =
    (handler: PersonHandler): RequestHandler =>
    async (req, res) => {
      const session = sessionOf(req);
      if (session === undefined) return endSession(req, res);
      // Tokens that ran out are mended by a refresh, so the rest of the session stays.
      if (session.access === undefined || session.id === undefined) return signedOut(res);
      const user = await readUser(checks, session.access, session.id);
      if (user === "unavailable") return unavailable(res);
      if (user === "expired") return signedOut(res);
      if (user === undefined || user.sub !== session.person) return endSession(req, res);
      await handler(req, res, user);
    };

  /**
   * The organisation, null for a person without one, or "unavailable" when the database cannot say. Who is signed in
   * is still answered then.
   */
  const organisationOf = async (find: FindOrganisation, email: string): Promise<Membership | null | "unavailable"> => {
    try {
      return (await find(email)) ?? null;
    } catch (error) {
      logError(error);
      return "unavailable";
    }
  };

  return {
    withPerson,

    signIn: async (req, res) => {
      // A JSON body cannot be sent from another site without the API's consent, so the sign-in needs no CSRF token.
      const input = req.is("application/json") ? readSignIn(req.body) : undefined;
      if (input === undefined) return sendError(res, "bad_request");
      // Only per email: behind CloudFront every visitor shares CloudFront's address.
      if (!perEmail.take(input.email)) return sendError(res, "too_many_tries");

      let tokens: SignInTokens;
      try {
        tokens = await provider.signIn(input.email, input.password);
      } catch (error) {
        // One answer for a wrong password and an unknown person, so it never tells who has an account.
        if (error instanceof SignInRefused) return sendError(res, "wrong_email_or_password");
        logFailure("sign_in_failed", error);
        return unavailable(res);
      }
      const user = await readUser(checks, tokens.accessToken, tokens.idToken);
      if (user === "unavailable") return unavailable(res);
      if (user === undefined || user === "expired" || !PERSON.test(user.sub)) {
        log.warn({ event: "sign_in_failed", reason: "TokensNotAccepted" }, "sign-in step failed");
        return sendError(res, "failed", { status: 502 });
      }
      startSession(res, tokens, user.sub);
      done(res);
    },

    me: withPerson(async (_req, res, user) => {
      const person = { name: user.name, email: user.email };
      if (findOrganisation === undefined) return void res.json(person);
      const membership = await organisationOf(findOrganisation, user.email);
      // The person's permissions come with who is signed in, so the web app never needs to know what each role may do.
      if (membership === null || membership === "unavailable") return void res.json({ ...person, organisation: membership, role: null, permissions: [], personId: null });
      const { id, name, role, personId } = membership;
      res.json({ ...person, organisation: { id, name }, role, permissions: permissionsOf(role), personId });
    }),

    refresh: async (req, res) => {
      const refreshToken = cookieOf(req, "refresh");
      const person = cookieOf(req, "person");
      if (!isToken(refreshToken) || person === undefined || !PERSON.test(person)) {
        clearAll(res);
        return signedOut(res);
      }
      let tokens: Tokens;
      try {
        tokens = await provider.refresh(refreshToken, person);
      } catch (error) {
        if (!(error instanceof SignInRefused)) {
          logFailure("refresh_failed", error);
          return unavailable(res);
        }
        clearAll(res);
        return signedOut(res);
      }
      const user = await readUser(checks, tokens.accessToken, tokens.idToken);
      if (user === "unavailable") return unavailable(res);
      // New tokens of another person would mean the cookies were mixed up.
      if (user === undefined || user === "expired" || user.sub !== person) {
        clearAll(res);
        return signedOut(res);
      }
      keepTokens(res, tokens);
      done(res);
    },

    signOut: async (req, res) => {
      const refreshToken = cookieOf(req, "refresh");
      clearAll(res);
      if (isToken(refreshToken)) {
        let timer: NodeJS.Timeout | undefined;
        const limit = new Promise<"late">((resolve) => {
          timer = setTimeout(() => resolve("late"), revokeLimitMs);
        });
        try {
          const outcome = await Promise.race([provider.revoke(refreshToken), limit]);
          if (outcome === "late") log.warn({ event: "sign_out_revoke_failed", reason: "Late" }, "sign-in step failed");
        } catch (error) {
          logFailure("sign_out_revoke_failed", error);
        } finally {
          clearTimeout(timer);
        }
      }
      done(res);
    },

    requireCsrf: (req, res, next) => {
      const expected = Buffer.from(cookieOf(req, "csrf") ?? "");
      const given = Buffer.from(req.get("X-CSRF-Token") ?? "");
      if (expected.length === 0 || expected.length !== given.length || !timingSafeEqual(expected, given)) {
        return sendError(res, "csrf_failed");
      }
      next();
    },
  };
}

/** The sign-in for this mode. Without one there are no routes, so every /api/v1/auth address answers 404. */
export function authRoutesFor(mode: AuthMode, env: Record<string, string | undefined>, findOrganisation?: FindOrganisation): AuthRoutes | undefined {
  if (mode.kind === "off") return undefined;
  if (mode.kind === "local") {
    const local = createLocalCognito(env);
    return createAuthRoutes({ provider: local.provider, checks: createTokenChecks(local.pool, local.keys), secureCookies: false, findOrganisation });
  }
  return createAuthRoutes({ provider: createCognitoProvider(mode.settings), checks: createTokenChecks(mode.settings), secureCookies: true, findOrganisation });
}
