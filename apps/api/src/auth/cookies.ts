import type { CookieOptions } from "express";

/** What each cookie holds. Only the expiry time and the CSRF token may be read by the page. */
const NAMES = {
  access: "rainy_day_access",
  id: "rainy_day_id",
  refresh: "rainy_day_refresh",
  /** Cognito's id of the person, which a refresh needs. */
  person: "rainy_day_person",
  /** When the access token expires, in seconds since 1970. */
  expires: "rainy_day_expires",
  csrf: "rainy_day_csrf",
} as const;

export type CookieKind = keyof typeof NAMES;

/** As long as the app client in infra/auth.tf keeps a refresh token valid. */
export const REFRESH_SECONDS = 30 * 24 * 60 * 60;

/**
 * The cookies of one setup. On AWS they are sent only over HTTPS, and the prefix `__Host-` makes the browser take them
 * only from this exact host, so a preview under another name of the domain can never set one. On a computer the site
 * is plain HTTP, which neither allows.
 */
export function cookieSetup(secure: boolean) {
  const names = Object.fromEntries(Object.entries(NAMES).map(([kind, name]) => [kind, secure ? `__Host-${name}` : name])) as Record<CookieKind, string>;
  const base: CookieOptions = { secure, sameSite: "lax", path: "/" };
  return {
    names,
    /** For `seconds`. Readable by scripts only when asked for. */
    options: (seconds: number, readable = false): CookieOptions => ({ ...base, httpOnly: !readable, maxAge: seconds * 1000 }),
    /** Without an age, so the browser drops the cookie. */
    clearOptions: (): CookieOptions => ({ ...base }),
  };
}

export type CookieSetup = ReturnType<typeof cookieSetup>;
