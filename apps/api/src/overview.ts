import type { Query } from "./fill-database.js";

export interface Overview {
  companies: { name: string; policies: number; claims: number; claimedCents: number }[];
  latestClaims: { id: number; policyNumber: string; company: string; description: string; status: string; amountCents: number; reportedOn: string; channel: string; decidedOn: string | null }[];
}

export type LoadOverview = () => Promise<Overview>;

/** The overview of one organisation, with only its own rows. */
export type LoadOrganisationOverview = (organisationId: number) => Promise<Overview>;

/** Only the one company whose id is the first value of the query. */
type Filter = "WHERE tenants.id = $1";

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
  SELECT claims.id,
         policies.policy_number AS "policyNumber",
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

// The public overview reads no claims at all, so a claim a person files never shows to everyone.
const publicCompanies = `
  SELECT tenants.name,
         coalesce(p.number, 0)::int AS policies,
         0 AS claims,
         0 AS "claimedCents"
  FROM tenants
  LEFT JOIN (SELECT tenant_id, count(*) AS number FROM policies GROUP BY tenant_id) AS p ON p.tenant_id = tenants.id
  ORDER BY tenants.name
  LIMIT 50
`;

async function emptyWithoutTables(load: () => Promise<Overview>): Promise<Overview> {
  try {
    return await load();
  } catch (error) {
    if (isMissingTable(error)) return { companies: [], latestClaims: [] };
    throw error;
  }
}

async function load(query: Query, filter: Filter, values?: unknown[]): Promise<Overview> {
  return emptyWithoutTables(async () => {
    const [companyRows, claimRows] = await Promise.all([query(companies(filter), values), query(latestClaims(filter), values)]);
    // The columns and their types are chosen in the two queries above.
    return { companies: companyRows.rows as Overview["companies"], latestClaims: claimRows.rows as Overview["latestClaims"] };
  });
}

/**
 * What the start page shows to everyone: each company with its number of policies. Its claims and their sum are always
 * 0 and the latest claims are empty, which older web apps still read. Empty while the database has no tables yet.
 */
export function createOverview(query: Query): LoadOverview {
  return () =>
    emptyWithoutTables(async () => {
      const { rows } = await query(publicCompanies);
      // The columns and their types are chosen in the query above.
      return { companies: rows as Overview["companies"], latestClaims: [] };
    });
}

/** The same, for one organisation only. */
export function createOrganisationOverview(query: Query): LoadOrganisationOverview {
  return (organisationId) => load(query, "WHERE tenants.id = $1", [organisationId]);
}
