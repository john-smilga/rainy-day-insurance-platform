/** The routes of the sign-in itself, which never lead to a refresh. */
const AUTH_ROUTES = new Set(["/api/v1/auth/sign-in", "/api/v1/auth/refresh", "/api/v1/auth/sign-out"]);

/**
 * The readable CSRF cookie: with `__Host-` on AWS, which is always HTTPS, and without it on a computer. Only the name
 * of the mode counts, so a cookie of the other name, set by anyone else, is never read.
 */
export const csrfCookieName = (secure: boolean) => (secure ? "__Host-rainy_day_csrf" : "rainy_day_csrf");

/** The value of the first of these cookies that is set. */
export function cookieValue(cookies: string, names: readonly string[]): string | undefined {
  const pairs = new Map(
    cookies
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => pair.includes("="))
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as const),
  );
  for (const name of names) {
    const value = pairs.get(name);
    if (value) return value;
  }
  return undefined;
}

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

/** What a refresh came to. */
type Refreshed = "refreshed" | "signed-out" | "unavailable";

/** Waits for the shared refresh until this caller's own signal aborts, which ends only this wait. */
function waitFor(refreshing: Promise<Refreshed>, signal: AbortSignal | null | undefined): Promise<Refreshed> {
  if (!signal) return refreshing;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    void refreshing.then(resolve).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Calls the API with the CSRF token. After a 401 it refreshes the session once, shared by every request that is
 * waiting at that moment, and then tries again once. It never refreshes when nobody was signed in, which the missing
 * CSRF cookie shows, and never for the routes of the sign-in.
 */
export function createApi({
  fetch,
  cookies,
  secure,
  refreshTimeoutMs = 8_000,
}: {
  fetch: Fetch;
  cookies: () => string;
  /** True on AWS, where the site is HTTPS and the API sets `__Host-` cookies. */
  secure: boolean;
  refreshTimeoutMs?: number;
}) {
  let refreshing: Promise<Refreshed> | undefined;
  const csrf = () => cookieValue(cookies(), [csrfCookieName(secure)]);

  const withCsrf = (init: RequestInit): RequestInit => {
    const token = csrf();
    if (token === undefined) return init;
    const headers = new Headers(init.headers);
    headers.set("X-CSRF-Token", token);
    return { ...init, headers };
  };

  const refreshOnce = async (): Promise<Refreshed> => {
    try {
      // Its own time limit: it serves every waiting request, so no single caller's signal may end it.
      const answer = await fetch("/api/v1/auth/refresh", withCsrf({ method: "POST", signal: AbortSignal.timeout(refreshTimeoutMs) }));
      if (answer.ok) return "refreshed";
      return answer.status === 401 ? "signed-out" : "unavailable";
    } catch {
      return "unavailable";
    }
  };

  return async function api(path: string, init: RequestInit = {}): Promise<Response> {
    const first = await fetch(path, withCsrf(init));
    if (first.status !== 401 || AUTH_ROUTES.has(path) || csrf() === undefined) return first;
    refreshing ??= refreshOnce().finally(() => {
      refreshing = undefined;
    });
    const outcome = await waitFor(refreshing, init.signal);
    if (outcome === "refreshed") return fetch(path, withCsrf(init));
    // Sign-in is out for now: the caller shows no sign-in rather than offering one.
    return outcome === "unavailable" ? new Response(null, { status: 503 }) : first;
  };
}

let shared: ReturnType<typeof createApi> | undefined;

/** The API of this page, with its cookies. */
export function api(path: string, init?: RequestInit): Promise<Response> {
  shared ??= createApi({
    fetch: (address, options) => fetch(address, options),
    cookies: () => (typeof document === "undefined" ? "" : document.cookie),
    secure: typeof location !== "undefined" && location.protocol === "https:",
  });
  return shared(path, init);
}
