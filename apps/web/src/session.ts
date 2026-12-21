import { api } from "./api";

/**
 * Who is signed in, as the API says. "unavailable" when it cannot be known: the API has no sign-in, as an older API or a
 * preview, or Cognito is out. No sign-in is offered then.
 */
export type Session =
  | {
      kind: "signed-in";
      name: string;
      email?: string;
      organisation?: SessionOrganisation;
      /** The person's role in their organisation, null without one. Missing with an older API, which has no roles. */
      role?: Role | null;
      /** What the person may do, as the API says. Missing with an older API, which lets everyone do everything. */
      permissions?: readonly Permission[];
      /** The person's id, to tell their own claims. Missing with an older API. */
      personId?: number | null;
    }
  | { kind: "signed-out" }
  | { kind: "unavailable" };

/** The names of the roles and permissions. The API alone decides which role may do what. */
export const ROLES = ["handler", "adjuster", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "claims.view",
  "claims.file",
  "claims.edit",
  "documents.upload",
  "claims.decide",
  "claims.own",
  "claims.assign",
  "claims.stage",
  "claims.close",
  "conditions.manage",
  "conditions.clear",
  "conditions.waive",
  "library.manage",
  "notes.add",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type Organisation = { id: number; name: string };

/**
 * The organisation of the person who is signed in: null when the person has none, "unavailable" when the API could not
 * say. Missing only with an older API, which knows no organisations.
 */
export type SessionOrganisation = Organisation | null | "unavailable";

const TIMEOUT_MS = 8_000;

const UNAVAILABLE: Session = { kind: "unavailable" };

function nameOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("name" in body)) return undefined;
  return typeof body.name === "string" && body.name.trim() !== "" ? body.name : undefined;
}

function emailOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("email" in body)) return undefined;
  return typeof body.email === "string" && body.email !== "" ? body.email : undefined;
}

/** The organisation as the API names it. Anything of another shape counts as one that cannot be known now. */
function organisationOf(body: unknown): SessionOrganisation | undefined {
  if (typeof body !== "object" || body === null || !("organisation" in body)) return undefined;
  const { organisation } = body;
  if (organisation === null || organisation === "unavailable") return organisation;
  if (typeof organisation !== "object" || !("id" in organisation) || !("name" in organisation)) return "unavailable";
  const { id, name } = organisation;
  return typeof id === "number" && Number.isInteger(id) && id > 0 && typeof name === "string" ? { id, name } : "unavailable";
}

const isRole = (value: unknown): value is Role => ROLES.some((role) => role === value);
const isPermission = (value: unknown): value is Permission => PERMISSIONS.some((permission) => permission === value);

/** The role, permissions and person id of the answer, each only when the API sent it. */
function accessOf(body: unknown): { role?: Role | null; permissions?: readonly Permission[]; personId?: number | null } {
  if (typeof body !== "object" || body === null) return {};
  const access: { role?: Role | null; permissions?: readonly Permission[]; personId?: number | null } = {};
  if ("role" in body) access.role = isRole(body.role) ? body.role : null;
  // A newer API may name permissions this app does not know; they are left out.
  if ("permissions" in body) access.permissions = Array.isArray(body.permissions) ? body.permissions.filter(isPermission) : [];
  if ("personId" in body) {
    const { personId } = body;
    access.personId = typeof personId === "number" && Number.isInteger(personId) && personId > 0 ? personId : null;
  }
  return access;
}

/** Asks the API who is signed in. The tokens stay in cookies that this code cannot read. */
export async function loadSession(signal: AbortSignal): Promise<Session> {
  try {
    const response = await api("/api/v1/auth/me", { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (response.status === 401) return { kind: "signed-out" };
    if (!response.ok) return UNAVAILABLE;
    const body: unknown = await response.json();
    const name = nameOf(body);
    if (name === undefined) return UNAVAILABLE;
    const organisation = organisationOf(body);
    const email = emailOf(body);
    return {
      kind: "signed-in",
      name,
      ...(email === undefined ? {} : { email }),
      ...(organisation === undefined ? {} : { organisation }),
      ...accessOf(body),
    };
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
