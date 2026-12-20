export interface Company {
  name: string;
  policies: number;
  claims: number;
  claimedCents: number;
}

export interface Claim {
  policyNumber: string;
  company: string;
  description: string;
  status: string;
  amountCents: number;
  reportedOn: string;
  /** Missing while an older API still runs. */
  channel?: string;
  /** Nothing while the claim is open, and missing while an older API still runs. */
  decidedOn?: string | null;
}

export interface Overview {
  companies: Company[];
  latestClaims: Claim[];
}

const TIMEOUT_MS = 8_000;

/** Whether a value is an object whose named fields have these types. */
function hasFields(value: unknown, fields: Record<string, "string" | "number">): boolean {
  if (typeof value !== "object" || value === null) return false;
  const entries = new Map<string, unknown>(Object.entries(value));
  return Object.entries(fields).every(([name, type]) => typeof entries.get(name) === type);
}

const isCompany = (value: unknown): value is Company =>
  hasFields(value, { name: "string", policies: "number", claims: "number", claimedCents: "number" });

/** Whether a field that an older API does not send is missing or has one of these types. */
function mayHave(value: unknown, name: string, isRight: (field: unknown) => boolean): boolean {
  if (typeof value !== "object" || value === null) return false;
  const field = new Map<string, unknown>(Object.entries(value)).get(name);
  return field === undefined || isRight(field);
}

const isText = (field: unknown) => typeof field === "string";

const isClaim = (value: unknown): value is Claim =>
  hasFields(value, { policyNumber: "string", company: "string", description: "string", status: "string", amountCents: "number", reportedOn: "string" }) &&
  mayHave(value, "channel", isText) &&
  mayHave(value, "decidedOn", (field) => field === null || isText(field));

function isOverview(body: unknown): body is Overview {
  if (typeof body !== "object" || body === null || !("companies" in body) || !("latestClaims" in body)) return false;
  const { companies, latestClaims } = body;
  return Array.isArray(companies) && companies.every(isCompany) && Array.isArray(latestClaims) && latestClaims.every(isClaim);
}

/** Asks the API what is in the database. Nothing when it cannot say. */
export async function loadOverview(signal: AbortSignal): Promise<Overview | undefined> {
  try {
    const response = await fetch("/api/overview", { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    return isOverview(body) ? body : undefined;
  } catch {
    return undefined;
  }
}
