import { makePolicies, makeTenants, type Size } from "./made-up-data.js";

export type Query = (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

/** How many rows go to the database at once. */
const BATCH = 1_000;

// A claim names its tenant too, and the database checks that it is the tenant of the policy.
const TABLES = `
  CREATE TABLE IF NOT EXISTS tenants (
    id integer PRIMARY KEY,
    name text NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS policies (
    id integer PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants (id),
    policy_number text NOT NULL UNIQUE,
    product text NOT NULL CHECK (product IN ('home', 'auto', 'travel', 'pet')),
    holder_name text NOT NULL,
    monthly_premium_cents integer NOT NULL CHECK (monthly_premium_cents > 0),
    starts_on date NOT NULL,
    UNIQUE (tenant_id, id)
  );
  CREATE TABLE IF NOT EXISTS claims (
    id integer PRIMARY KEY,
    tenant_id integer NOT NULL,
    policy_id integer NOT NULL,
    status text NOT NULL CHECK (status IN ('open', 'in review', 'approved', 'rejected')),
    description text NOT NULL,
    amount_cents integer NOT NULL CHECK (amount_cents > 0),
    reported_on date NOT NULL,
    FOREIGN KEY (tenant_id, policy_id) REFERENCES policies (tenant_id, id)
  );
  CREATE INDEX IF NOT EXISTS claims_policy ON claims (tenant_id, policy_id);
`;

/** Table and column names come only from this file. The rows travel as one JSON value. */
async function insert(query: Query, table: string, columns: Record<string, string>, rows: object[]): Promise<void> {
  const names = Object.keys(columns).join(", ");
  const types = Object.entries(columns)
    .map(([name, type]) => `${name} ${type}`)
    .join(", ");
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = JSON.stringify(rows.slice(start, start + BATCH));
    await query(`INSERT INTO ${table} (${names}) SELECT ${names} FROM json_to_recordset($1) AS row (${types})`, [batch]);
  }
}

export interface Counts {
  tenants: number;
  policies: number;
  claims: number;
}

/** Makes the three tables when they are missing, empties them and fills them. All or nothing. */
export async function fillDatabase(query: Query, size: Size): Promise<Counts> {
  const counts: Counts = { tenants: size.tenants, policies: 0, claims: 0 };
  await query("BEGIN");
  try {
    await query(TABLES);
    await query("TRUNCATE claims, policies, tenants");
    const tenants = makeTenants(size);
    await insert(query, "tenants", { id: "integer", name: "text" }, tenants);
    for (const tenant of tenants) {
      const { policies, claims } = makePolicies(tenant, size);
      await insert(
        query,
        "policies",
        {
          id: "integer",
          tenant_id: "integer",
          policy_number: "text",
          product: "text",
          holder_name: "text",
          monthly_premium_cents: "integer",
          starts_on: "date",
        },
        policies.map((policy) => ({
          id: policy.id,
          tenant_id: policy.tenantId,
          policy_number: policy.policyNumber,
          product: policy.product,
          holder_name: policy.holderName,
          monthly_premium_cents: policy.monthlyPremiumCents,
          starts_on: policy.startsOn,
        })),
      );
      await insert(
        query,
        "claims",
        { id: "integer", tenant_id: "integer", policy_id: "integer", status: "text", description: "text", amount_cents: "integer", reported_on: "date" },
        claims.map((claim) => ({
          id: claim.id,
          tenant_id: claim.tenantId,
          policy_id: claim.policyId,
          status: claim.status,
          description: claim.description,
          amount_cents: claim.amountCents,
          reported_on: claim.reportedOn,
        })),
      );
      counts.policies += policies.length;
      counts.claims += claims.length;
    }
    await query("COMMIT");
  } catch (error) {
    await query("ROLLBACK");
    throw error;
  }
  return counts;
}

/** How much to make. The second number is for trying out a slow query with a lot of data. */
export function readSize(env: Record<string, string | undefined>): Size {
  const value = env.POLICIES_PER_TENANT ?? "100";
  if (!/^[1-9]\d{0,5}$/.test(value)) throw new Error("POLICIES_PER_TENANT must be a number from 1 to 999999.");
  return { tenants: 5, policiesPerTenant: Number(value) };
}
