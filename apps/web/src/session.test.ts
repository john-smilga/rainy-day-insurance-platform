import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSession, signIn, signOut } from "./session";

const open = () => new AbortController().signal;

function answerWith(answer: () => Promise<Response>) {
  const fake = vi.fn((_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fake);
  return fake;
}

afterEach(() => vi.unstubAllGlobals());

describe("loadSession", () => {
  it("knows the person who is signed in", async () => {
    const fake = answerWith(async () => Response.json({ name: "Jordan Example", email: "jordan@example.com" }));
    expect(await loadSession(open())).toEqual({ kind: "signed-in", name: "Jordan Example", email: "jordan@example.com" });
    expect(fake.mock.calls[0]?.[0]).toBe("/api/v1/auth/me");
  });

  it("knows the organisation of the person", async () => {
    answerWith(async () => Response.json({ name: "Jordan Example", email: "jordan@example.com", organisation: { id: 1, name: "Umbrella & Sons" } }));
    expect(await loadSession(open())).toEqual({ kind: "signed-in", name: "Jordan Example", email: "jordan@example.com", organisation: { id: 1, name: "Umbrella & Sons" } });
  });

  it.each([null, "unavailable"] as const)("knows the organisation %j", async (organisation) => {
    answerWith(async () => Response.json({ name: "Riley Example", email: "riley@example.com", organisation }));
    expect(await loadSession(open())).toEqual({ kind: "signed-in", name: "Riley Example", email: "riley@example.com", organisation });
  });

  it("knows the role, permissions and person id", async () => {
    answerWith(async () =>
      Response.json({ name: "Casey Example", email: "casey@example.com", organisation: { id: 2, name: "Puddle Mutual" }, role: "adjuster", permissions: ["claims.view", "claims.decide"], personId: 7 }),
    );
    expect(await loadSession(open())).toEqual({
      kind: "signed-in",
      name: "Casey Example",
      email: "casey@example.com",
      organisation: { id: 2, name: "Puddle Mutual" },
      role: "adjuster",
      permissions: ["claims.view", "claims.decide"],
      personId: 7,
    });
  });

  it("keeps them missing when an older API does not send them", async () => {
    answerWith(async () => Response.json({ name: "Casey Example", organisation: { id: 2, name: "Puddle Mutual" } }));
    const session = await loadSession(open());
    for (const field of ["role", "permissions", "personId"]) expect(session.kind === "signed-in" && field in session).toBe(false);
  });

  it("reads no role, no permissions and no person id as sent", async () => {
    answerWith(async () => Response.json({ name: "Casey Example", organisation: null, role: null, permissions: [], personId: null }));
    expect(await loadSession(open())).toMatchObject({ role: null, permissions: [], personId: null });
  });

  it("drops permission names it does not know, as a newer API may send", async () => {
    answerWith(async () => Response.json({ name: "Casey Example", role: "adjuster", permissions: ["claims.view", "people.invite", 7, "claims.decide"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "claims.decide"] });
  });

  it("keeps the permissions to own and assign claims", async () => {
    answerWith(async () => Response.json({ name: "Jordan Example", role: "manager", permissions: ["claims.view", "claims.assign"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "claims.assign"] });
    answerWith(async () => Response.json({ name: "Avery Example", role: "handler", permissions: ["claims.view", "claims.own"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "claims.own"] });
  });

  it("keeps the permissions to move the stage before the decision and after it", async () => {
    answerWith(async () => Response.json({ name: "Jordan Example", role: "manager", permissions: ["claims.view", "claims.stage", "claims.close"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "claims.stage", "claims.close"] });
  });

  it("keeps the permissions to manage, clear and waive conditions", async () => {
    const permissions = ["claims.view", "conditions.manage", "conditions.clear", "conditions.waive"];
    answerWith(async () => Response.json({ name: "Jordan Example", role: "manager", permissions }));
    expect(await loadSession(open())).toMatchObject({ permissions });
  });

  it("keeps the permission to change the condition library", async () => {
    answerWith(async () => Response.json({ name: "Quinn Example", role: "admin", permissions: ["claims.view", "library.manage"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "library.manage"] });
  });

  it("keeps the permission to add notes", async () => {
    answerWith(async () => Response.json({ name: "Morgan Example", role: "adjuster", permissions: ["claims.view", "notes.add"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "notes.add"] });
  });

  it("keeps the permission to correct the incident details", async () => {
    answerWith(async () => Response.json({ name: "Avery Example", role: "handler", permissions: ["claims.view", "claims.file", "claims.edit"] }));
    expect(await loadSession(open())).toMatchObject({ permissions: ["claims.view", "claims.file", "claims.edit"] });
  });

  it.each([{ "claims.view": true }, "claims.view", null, 1])("counts permissions of %j as none", async (permissions) => {
    answerWith(async () => Response.json({ name: "Casey Example", role: "adjuster", permissions }));
    expect(await loadSession(open())).toMatchObject({ permissions: [] });
  });

  it.each(["owner", "Manager", 1])("reads an unknown role %j as no role", async (role) => {
    answerWith(async () => Response.json({ name: "Casey Example", role }));
    expect(await loadSession(open())).toMatchObject({ role: null });
  });

  it.each([0, -1, 1.5, "7"])("reads a person id of %j as none", async (personId) => {
    answerWith(async () => Response.json({ name: "Casey Example", personId }));
    expect(await loadSession(open())).toMatchObject({ personId: null });
  });

  it("knows a person without an email, which is not needed to sign in", async () => {
    answerWith(async () => Response.json({ name: "Jordan Example" }));
    expect(await loadSession(open())).toEqual({ kind: "signed-in", name: "Jordan Example" });
  });

  it("knows no organisation from an older API, which sends none", async () => {
    answerWith(async () => Response.json({ name: "Jordan Example", email: "jordan@example.com" }));
    const session = await loadSession(open());
    expect(session).toEqual({ kind: "signed-in", name: "Jordan Example", email: "jordan@example.com" });
    expect(session.kind === "signed-in" && "organisation" in session).toBe(false);
  });

  it.each([
    ["an id that is not a number", { id: "1", name: "Umbrella & Sons" }],
    ["an id of zero", { id: 0, name: "Umbrella & Sons" }],
    ["no name", { id: 1 }],
    ["another word", "Umbrella & Sons"],
    ["a number", 1],
  ])("counts an organisation with %s as unavailable", async (_name, organisation) => {
    answerWith(async () => Response.json({ name: "Jordan Example", email: "jordan@example.com", organisation }));
    expect(await loadSession(open())).toEqual({ kind: "signed-in", name: "Jordan Example", email: "jordan@example.com", organisation: "unavailable" });
  });

  it("is signed out on 401", async () => {
    answerWith(async () => Response.json({ status: "signed out" }, { status: 401 }));
    expect(await loadSession(open())).toEqual({ kind: "signed-out" });
  });

  it.each([
    ["404 from an API without sign-in", () => Promise.resolve(new Response("Not found", { status: 404 }))],
    ["503 while Cognito is out", () => Promise.resolve(Response.json({ status: "unavailable" }, { status: 503 }))],
    ["a web page with status 200", () => Promise.resolve(new Response("<!doctype html>"))],
    ["an answer without a name", () => Promise.resolve(Response.json({ name: " " }))],
    ["a failed network", () => Promise.reject(new TypeError("made-up failure"))],
  ])("shows nothing for %s", async (_name, answer) => {
    answerWith(answer);
    expect(await loadSession(open())).toEqual({ kind: "unavailable" });
  });
});

describe("signIn", () => {
  it("posts the email and password as JSON", async () => {
    const fake = answerWith(async () => new Response(null, { status: 204 }));
    expect(await signIn("jordan@example.com", "made-up-password")).toBe("signed-in");
    const [url, init] = fake.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual(["/api/v1/auth/sign-in", "POST", '{"email":"jordan@example.com","password":"made-up-password"}']);
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
  });

  it.each([
    [401, "wrong"],
    [400, "wrong"],
    [429, "too-many"],
    [503, "unavailable"],
    [404, "unavailable"],
  ] as const)("reads %i as %s", async (code, result) => {
    answerWith(async () => new Response(null, { status: code }));
    expect(await signIn("jordan@example.com", "made-up-password")).toBe(result);
  });
  it("gives up when the connection stalls", async () => {
    // The time limit has already run out; the made-up network never answers on its own.
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("made-up limit", "TimeoutError")));
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })));
    try {
      expect(await signIn("jordan@example.com", "made-up-password")).toBe("unavailable");
      expect(await signOut()).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not count a 200 HTML page after a redirect as signed in", async () => {
    answerWith(async () => new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    expect(await signIn("jordan@example.com", "made-up-password")).toBe("unavailable");
  });
});

describe("signOut", () => {
  it("is done when the API confirms", async () => {
    const fake = answerWith(async () => new Response(null, { status: 204 }));
    expect(await signOut()).toBe(true);
    expect([fake.mock.calls[0]?.[0], fake.mock.calls[0]?.[1]?.method]).toEqual(["/api/v1/auth/sign-out", "POST"]);
  });

  it.each([
    ["404 from an older API", async () => new Response("Not found", { status: 404 })],
    ["a refused CSRF token", async () => new Response(null, { status: 403 })],
    ["Cognito out", async () => new Response(null, { status: 503 })],
    ["a 200 HTML page after a redirect", async () => new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } })],
    ["a failed network", () => Promise.reject(new TypeError("made-up failure"))],
  ])("fails, and goes nowhere, after %s", async (_name, answer) => {
    answerWith(answer);
    expect(await signOut()).toBe(false);
  });
});
