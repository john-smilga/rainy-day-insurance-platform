import type { Query } from "./fill-database.js";

export interface Overview {
  companies: { name: string; policies: number; claims: number; claimedCents: number }[];
  latestClaims: { policyNumber: string; company: string; description: string; status: string; amountCents: number; reportedOn: string; channel: string; decidedOn: string | null }[];
}

export type LoadOverview = () => Promise<Overview>;

/** The overview of one organisation, with only its own rows. */
export type LoadOrganisationOverview = (organisationId: number) => Promise<Overview>;

/** Either every company, or only the one whose id is the first value of the query. */
type Filter = "" | "WHERE tenants.id = $1";

// Counted per table first, so a company with many policies and claims does not multiply the rows.
const companies = (filter: Filter) => `
  SELECT tenants.name,
         coalesce(p.number, 0)::int AS policies,
         coalesce(c.number, 0)::int AS claims,
         coalesce(c.cents, 0)::float8 AS "claimedCents"
  FROM tenants
  LEFT JOIN (SELECT tenant_id, count(*) AS number FROM policies GROUP BY tenant_id) AS p ON p.tenant_id = tenants.id
  LEFT JOIN (SELECT tenant_id, count(*) AS number, sum(amount_cents) AS cents FROM claims GROUP BY tenant_id) AS c ON c.tenant_id = tenants.id
  ${filter}
  ORDER BY tenants.name
  LIMIT 50
`;

const latestClaims = (filter: Filter) => `
  SELECT policies.policy_number AS "policyNumber",
         tenants.name AS company,
         claims.description,
         claims.status,
         claims.amount_cents AS "amountCents",
         claims.reported_on::text AS "reportedOn",
         claims.channel,
         claims.decided_on::text AS "decidedOn"
  FROM claims
  JOIN policies ON policies.tenant_id = claims.tenant_id AND policies.id = claims.policy_id
  JOIN tenants ON tenants.id = claims.tenant_id
  ${filter}
  ORDER BY claims.reported_on DESC, claims.id DESC
  LIMIT 10
`;

const isMissingTable = (error: unknown) => error instanceof Error && "code" in error && error.code === "42P01";

async function load(query: Query, filter: Filter, values?: unknown[]): Promise<Overview> {
  try {
    const [companyRows, claimRows] = await Promise.all([query(companies(filter), values), query(latestClaims(filter), values)]);
    // The columns and their types are chosen in the two queries above.
    return { companies: companyRows.rows as Overview["companies"], latestClaims: claimRows.rows as Overview["latestClaims"] };
  } catch (error) {
    if (isMissingTable(error)) return { companies: [], latestClaims: [] };
    throw error;
  }
}

/** What the start page shows to everyone. Empty while the database has no tables yet. */
export function createOverview(query: Query): LoadOverview {
  return () => load(query, "");
}

/** The same, for one organisation only. */
export function createOrganisationOverview(query: Query): LoadOrganisationOverview {
  return (organisationId) => load(query, "WHERE tenants.id = $1", [organisationId]);
}
