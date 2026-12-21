import { api } from "./api";
import type { Session } from "./session";

export interface Company {
  name: string;
  policies: number;
  claims: number;
  claimedCents: number;
}

export interface Claim {
  /** Missing while an older API still runs. */
  id?: number;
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

/** Where the overview of the start page comes from. */
export type OverviewSource = { kind: "organisation"; id: number; name: string } | { kind: "public" };

/** What the start page shows: an overview to load, or a message about the person's organisation instead. */
export type OverviewPlan = OverviewSource | { kind: "no-organisation" } | { kind: "organisation-unavailable" };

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
  mayHave(value, "id", (field) => Number.isInteger(field)) &&
  mayHave(value, "channel", isText) &&
  mayHave(value, "decidedOn", (field) => field === null || isText(field));

function isOverview(body: unknown): body is Overview {
  if (typeof body !== "object" || body === null || !("companies" in body) || !("latestClaims" in body)) return false;
  const { companies, latestClaims } = body;
  return Array.isArray(companies) && companies.every(isCompany) && Array.isArray(latestClaims) && latestClaims.every(isClaim);
}

/**
 * The organisation's overview when the person who is signed in has one, and a message when the person has none or
 * the API cannot say. The public overview when nobody is signed in, the sign-in is not offered, or an older API names
 * no organisation at all. Nothing while the session is still being asked.
 */
export function overviewSource(session: Session | "loading"): OverviewPlan | undefined {
  if (session === "loading") return undefined;
  if (session.kind !== "signed-in" || session.organisation === undefined) return { kind: "public" };
  if (session.organisation === null) return { kind: "no-organisation" };
  if (session.organisation === "unavailable") return { kind: "organisation-unavailable" };
  return { kind: "organisation", ...session.organisation };
}

/** What the start page shows below the system status. */
export type OverviewView =
  | { kind: "loading" }
  /** "public" is everyone's overview, which names the companies and their policies only. */
  | { kind: "shown"; overview: Overview; scope: "public" | "organisation" }
  | { kind: "failed" }
  | { kind: "no-organisation" }
  | { kind: "organisation-unavailable" };

/**
 * Follows the session and shows the overview that belongs to it, naming the session it is for. Each new session hides
 * what was shown and cancels the question of the one before, so an answer about another organisation, however late,
 * never shows.
 */
export function createOverviewView(
  load: (signal: AbortSignal, source: OverviewSource) => Promise<Overview | undefined>,
  showFor: (session: Session | "loading", view: OverviewView) => void,
) {
  let controller = new AbortController();
  return {
    sessionChanged(session: Session | "loading"): void {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      const show = (view: OverviewView) => showFor(session, view);
      const plan = overviewSource(session);
      if (plan?.kind === "no-organisation" || plan?.kind === "organisation-unavailable") return show({ kind: plan.kind });
      show({ kind: "loading" });
      if (plan === undefined) return;
      void load(signal, plan).then((overview) => {
        const scope = plan.kind === "organisation" ? "organisation" : "public";
        if (!signal.aborted) show(overview === undefined ? { kind: "failed" } : { kind: "shown", overview, scope });
      });
    },
    stop(): void {
      controller.abort();
    },
  };
}

/** Asks the API what is in the database, for everyone or for one organisation. Nothing when it cannot say. */
export async function loadOverview(signal: AbortSignal, source: OverviewSource = { kind: "public" }): Promise<Overview | undefined> {
  try {
    const timed = { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) };
    // The organisation's data needs the session cookies, which the API mends with a refresh when they ran out.
    const response = source.kind === "organisation" ? await api(`/api/v1/organisations/${source.id}/overview`, timed) : await fetch("/api/overview", timed);
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    return isOverview(body) ? body : undefined;
  } catch {
    return undefined;
  }
}
