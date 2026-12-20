import { JwtExpiredError } from "aws-jwt-verify/error";
import { TokenCheckUnavailable, type TokenChecks } from "./token-checks.js";

/** Who is signed in, as the web app shows it, with Cognito's id of the person. */
export type User = { sub: string; name: string; email: string };

/**
 * The person when the access token and the ID token are both right and carry the same `sub`. "unavailable" when the
 * keys of the user pool cannot be had, "expired" when the only fault is that a token has run out, which a refresh
 * mends, and nothing for anything else: a bad signature, another client, another token use or another person.
 */
export async function readUser(checks: TokenChecks, access: string, id: string): Promise<User | "unavailable" | "expired" | undefined> {
  const [accessCheck, idCheck] = await Promise.allSettled([checks.access(access), checks.id(id)]);
  const failures = [accessCheck, idCheck].flatMap((check) => (check.status === "rejected" ? [check.reason] : []));
  if (failures.some((reason) => reason instanceof TokenCheckUnavailable)) return "unavailable";
  if (failures.length > 0) return failures.every((reason) => reason instanceof JwtExpiredError) ? "expired" : undefined;
  if (accessCheck.status !== "fulfilled" || idCheck.status !== "fulfilled") return undefined;
  const { sub, name, email } = idCheck.value;
  if (accessCheck.value.sub !== sub || typeof email !== "string" || email === "") return undefined;
  return { sub, email, name: typeof name === "string" && name.trim() !== "" ? name.trim() : email };
}
