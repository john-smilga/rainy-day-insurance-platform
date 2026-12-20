import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Account } from "./account";

const show = (session: Parameters<typeof Account>[0]["session"], signOutFailed = false) =>
  renderToStaticMarkup(<Account session={session} onSignOut={() => undefined} signOutFailed={signOutFailed} />);

describe("Account", () => {
  it("offers a sign-in to a person who is signed out", () => {
    const html = show({ kind: "signed-out" });
    expect(html).toContain('href="/sign-in"');
    expect(html).toContain("Sign in");
    expect(html).not.toContain("Sign out");
  });

  it("shows the name and a sign-out to a person who is signed in", () => {
    const html = show({ kind: "signed-in", name: "Jordan Example" });
    expect(html).toContain("Jordan Example");
    expect(html).toContain("Sign out");
    expect(html).not.toContain("/sign-in");
  });

  it("says that a sign-out failed, and keeps the name and the way out", () => {
    const html = show({ kind: "signed-in", name: "Jordan Example" }, true);
    expect(html).toContain("Sign-out failed. Try again.");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Jordan Example");
    expect(html).toContain("Sign out");
    expect(show({ kind: "signed-in", name: "Jordan Example" })).not.toContain("failed");
  });

  it.each(["loading", { kind: "unavailable" }] as const)("shows nothing while %j", (session) => {
    expect(show(session)).toBe("");
  });
});
