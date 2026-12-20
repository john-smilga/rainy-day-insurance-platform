import { describe, expect, it, vi } from "vitest";
import { cookieValue, createApi, csrfCookieName } from "./api";

type Answer = (path: string, init?: RequestInit) => Promise<Response>;

/** A made-up API with the readable cookies of a browser. */
function setup(answer: Answer, cookies = "__Host-rainy_day_csrf=made-up-csrf") {
  const fetch = vi.fn(answer);
  return { fetch, api: createApi({ fetch, cookies: () => cookies, secure: true }) };
}

const status = (code: number) => new Response(null, { status: code });
const pathsOf = (fetch: ReturnType<typeof setup>["fetch"]) => fetch.mock.calls.map(([path]) => path);

describe("cookieValue", () => {
  it("finds the first set name, with or without the prefix", () => {
    expect(cookieValue("a=1; rainy_day_csrf=local-token", ["__Host-rainy_day_csrf", "rainy_day_csrf"])).toBe("local-token");
    expect(cookieValue("__Host-rainy_day_csrf=aws-token", ["__Host-rainy_day_csrf", "rainy_day_csrf"])).toBe("aws-token");
    expect(cookieValue("", ["rainy_day_csrf"])).toBeUndefined();
  });
});

describe("the CSRF cookie of each mode", () => {
  it.each([
    [true, "rainy_day_csrf=planted", "__Host-rainy_day_csrf"],
    [false, "__Host-rainy_day_csrf=planted", "rainy_day_csrf"],
  ])("with secure %s reads only %s, never the other name", async (secure, other, own) => {
    expect(csrfCookieName(secure)).toBe(own);
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => status(401));
    const api = createApi({ fetch, cookies: () => other, secure });
    await api("/api/v1/auth/me");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has("x-csrf-token")).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads the plain name on a computer", async () => {
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => status(204));
    await createApi({ fetch, cookies: () => "rainy_day_csrf=local-token", secure: false })("/api/v1/auth/sign-out", { method: "POST" });
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-csrf-token")).toBe("local-token");
  });
});

describe("createApi", () => {
  it("sends the CSRF token with every request", async () => {
    const { api, fetch } = setup(async () => status(204));
    await api("/api/v1/auth/sign-out", { method: "POST" });
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("x-csrf-token")).toBe("made-up-csrf");
  });

  it("refreshes once for several requests that get a 401 at the same time, then tries each again once", async () => {
    let refreshed = false;
    const { api, fetch } = setup(async (path) => {
      if (path === "/api/v1/auth/refresh") {
        await new Promise((resolve) => setTimeout(resolve, 5));
        refreshed = true;
        return status(204);
      }
      return refreshed ? Response.json({ name: "Jordan Example" }) : status(401);
    });
    const answers = await Promise.all([api("/api/v1/auth/me"), api("/api/v1/claims"), api("/api/v1/policies")]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(pathsOf(fetch).filter((path) => path === "/api/v1/auth/refresh")).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("tries again only once, also when the second try gets a 401", async () => {
    const { api, fetch } = setup(async (path) => (path === "/api/v1/auth/refresh" ? status(204) : status(401)));
    expect((await api("/api/v1/auth/me")).status).toBe(401);
    expect(pathsOf(fetch)).toEqual(["/api/v1/auth/me", "/api/v1/auth/refresh", "/api/v1/auth/me"]);
  });

  it("gives the 401 when the refresh says signed out, and 503 when it is unavailable", async () => {
    for (const [refresh, expected] of [
      [401, 401],
      [503, 503],
    ]) {
      const { api } = setup(async (path) => (path === "/api/v1/auth/refresh" ? status(refresh ?? 0) : status(401)));
      expect((await api("/api/v1/auth/me")).status).toBe(expected);
    }
  });

  it("never refreshes when nobody was signed in", async () => {
    const { api, fetch } = setup(async () => status(401), "");
    expect((await api("/api/v1/auth/me")).status).toBe(401);
    expect(pathsOf(fetch)).toEqual(["/api/v1/auth/me"]);
  });

  it.each(["/api/v1/auth/sign-in", "/api/v1/auth/refresh", "/api/v1/auth/sign-out"])("never refreshes for %s", async (path) => {
    const { api, fetch } = setup(async () => status(401));
    expect((await api(path, { method: "POST" })).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gives up a refresh that never answers, and says unavailable", async () => {
    const fetch = vi.fn((path: string, init?: RequestInit) => {
      if (path !== "/api/v1/auth/refresh") return Promise.resolve(status(401));
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    });
    const api = createApi({ fetch, cookies: () => "rainy_day_csrf=made-up-csrf", secure: false, refreshTimeoutMs: 20 });
    expect((await api("/api/v1/auth/me")).status).toBe(503);
  });

  it("lets a caller stop waiting for a stalled refresh, without ending it for the others", async () => {
    let refreshSignal: AbortSignal | undefined;
    const fetch = vi.fn((path: string, init?: RequestInit) => {
      if (path !== "/api/v1/auth/refresh") return Promise.resolve(status(401));
      refreshSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    const api = createApi({ fetch, cookies: () => "rainy_day_csrf=made-up-csrf", secure: false });
    const caller = new AbortController();
    const mine = api("/api/v1/auth/me", { signal: caller.signal });
    void api("/api/v1/claims");
    await vi.waitFor(() => expect(refreshSignal).toBeDefined());
    caller.abort(new Error("made-up stop"));
    await expect(mine).rejects.toThrow("made-up stop");
    expect(refreshSignal?.aborted).toBe(false);
  });
});
