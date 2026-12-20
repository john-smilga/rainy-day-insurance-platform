import { api } from "./api";

/**
 * Who is signed in, as the API says. "unavailable" when it cannot be known: the API has no sign-in, as an older API or a
 * preview, or Cognito is out. No sign-in is offered then.
 */
export type Session = { kind: "signed-in"; name: string } | { kind: "signed-out" } | { kind: "unavailable" };

const TIMEOUT_MS = 8_000;

const UNAVAILABLE: Session = { kind: "unavailable" };

function nameOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("name" in body)) return undefined;
  return typeof body.name === "string" && body.name.trim() !== "" ? body.name : undefined;
}

/** Asks the API who is signed in. The tokens stay in cookies that this code cannot read. */
export async function loadSession(signal: AbortSignal): Promise<Session> {
  try {
    const response = await api("/api/v1/auth/me", { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (!response.ok) return UNAVAILABLE;
    const name = nameOf(await response.json());
    return name === undefined ? UNAVAILABLE : { kind: "signed-in", name };
  } catch {
    return UNAVAILABLE;
  }
}

/** Why a sign-in did not work. */
export type SignInFailure = "wrong" | "too-many" | "unavailable";

/** Sends the email and password to the API, which asks Cognito. Nothing is kept here. */
export async function signIn(email: string, password: string): Promise<"signed-in" | SignInFailure> {
  try {
    const response = await api("/api/v1/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Only the answer the API gives. A page with 200 after a redirect confirms nothing.
    if (response.status === 204) return "signed-in";
    // A form the API refuses can only be a wrong email.
    if (response.status === 401 || response.status === 400) return "wrong";
    return response.status === 429 ? "too-many" : "unavailable";
  } catch {
    return "unavailable";
  }
}

/**
 * Ends the session on the API. False when the API gives no answer or does not confirm, such as an older API that
 * answers 404: the cookies may still be there, so nothing may look signed out.
 */
export async function signOut(): Promise<boolean> {
  try {
    return (await api("/api/v1/auth/sign-out", { method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS) })).status === 204;
  } catch {
    return false;
  }
}
