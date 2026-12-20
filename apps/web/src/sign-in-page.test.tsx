import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "./session";
import { failureMessage, recheckOnReturn, SignInForm, sendSignIn, signInPageFor } from "./sign-in-page";

const draw = (sending: boolean) => renderToStaticMarkup(<SignInForm sending={sending} failure={undefined} onSubmit={() => undefined} onDismiss={() => undefined} />);

describe("the sign-in page", () => {
  it("asks for the email and password with the browser's own fill-in names", () => {
    const html = draw(false);
    expect(html).toContain('type="email"');
    expect(html).toMatch(/autocomplete="username"/i);
    expect(html).toMatch(/type="password"[^>]*autoComplete="current-password"|autoComplete="current-password"[^>]*type="password"/i);
    expect(html).toContain(">Sign in<");
  });

  it("cannot be sent twice while it waits", () => {
    expect(draw(true)).toContain("Signing in…");
    expect(draw(true)).toMatch(/<button[^>]*disabled/);
  });

  it("says the same for a wrong password and an unknown email, and something else for the rest", () => {
    expect(failureMessage("wrong")).toBe("The email or the password is not right.");
    expect(new Set([failureMessage("wrong"), failureMessage("too-many"), failureMessage("unavailable")]).size).toBe(3);
  });
});

describe("a direct visit to /sign-in", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["nobody is signed in", () => Promise.resolve(Response.json({ status: "signed out" }, { status: 401 })), "form"],
    ["someone is signed in", () => Promise.resolve(Response.json({ name: "Jordan Example", email: "jordan@example.com" })), "start"],
    ["an older API has no sign-in", () => Promise.resolve(new Response("Not found", { status: 404 })), "start"],
    ["Cognito is out", () => Promise.resolve(Response.json({ status: "unavailable" }, { status: 503 })), "start"],
    ["the network fails", () => Promise.reject(new TypeError("made-up failure")), "start"],
  ])("when %s, shows the %s page", async (_name, answer, page) => {
    const fetch = vi.fn((_url: string, _init?: RequestInit) => answer());
    vi.stubGlobal("fetch", fetch);
    expect(await signInPageFor(new AbortController().signal)).toBe(page);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/v1/auth/me");
  });
});

describe("sending the form", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("replaces the form with the start page after a sign-in, so going back never shows it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    const location = { replace: vi.fn() };
    expect(await sendSignIn("jordan@example.com", "made-up-password", location)).toBeUndefined();
    expect(location.replace).toHaveBeenCalledWith("/");
  });

  it("stays and gives back the failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    const location = { replace: vi.fn() };
    expect(await sendSignIn("jordan@example.com", "made-up-wrong", location)).toBe("wrong");
    expect(location.replace).not.toHaveBeenCalled();
  });
});

describe("returning to the sign-in page", () => {
  const page = () => ({ window: new EventTarget(), document: Object.assign(new EventTarget(), { visibilityState: "visible" }) });

  it.each([
    [{ kind: "signed-in", name: "Jordan Example" } as Session, 1],
    [{ kind: "signed-out" } as Session, 0],
    [{ kind: "unavailable" } as Session, 0],
  ])("goes to the start page only when signed in (%o)", async (session, leaves) => {
    const events = page();
    const location = { replace: vi.fn() };
    const reset = vi.fn();
    const load = vi.fn(async () => session);
    const stop = recheckOnReturn(events, location, reset, load);
    events.window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(location.replace).toHaveBeenCalledTimes(leaves);
    stop();
    events.window.dispatchEvent(new Event("focus"));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps the form disabled when the window gets the focus while a sign-in is on its way", async () => {
    const events = page();
    const reset = vi.fn();
    const load = vi.fn(async (): Promise<Session> => ({ kind: "signed-out" }));
    recheckOnReturn(events, { replace: vi.fn() }, reset, load);
    events.window.dispatchEvent(new Event("focus"));
    events.document.dispatchEvent(new Event("visibilitychange"));
    events.window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(reset).not.toHaveBeenCalled();
  });

  it("makes the form usable again when the browser shows the page from its cache", () => {
    const events = page();
    const reset = vi.fn();
    const stop = recheckOnReturn(events, { replace: vi.fn() }, reset, async () => ({ kind: "signed-out" }));
    events.window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(reset).toHaveBeenCalledTimes(1);
    stop();
    events.window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("ignores an answer that comes after it stopped watching", async () => {
    const events = page();
    const location = { replace: vi.fn() };
    let answer: (session: Session) => void = () => undefined;
    const load = vi.fn(() => new Promise<Session>((resolve) => (answer = resolve)));
    const stop = recheckOnReturn(events, location, () => undefined, load);
    events.document.dispatchEvent(new Event("visibilitychange"));
    stop();
    answer({ kind: "signed-in", name: "Jordan Example" });
    await Promise.resolve();
    expect(location.replace).not.toHaveBeenCalled();
  });
});
