import { assignersOf, filersOf, makePeople, makePolicies, makeTenants, ownersOf, type Size } from "./made-up-data.js";

export type Query = (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

/** How many rows go to the database at once. */
const BATCH = 1_000;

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
  people: number;
  policies: number;
  claims: number;
  assignments: number;
}

/** Empties the tables and fills them. All or nothing. */
export async function fillDatabase(query: Query, size: Size): Promise<Counts> {
  const counts: Counts = { tenants: size.tenants, people: 0, policies: 0, claims: 0, assignments: 0 };
  await query("BEGIN");
  try {
    // Not TRUNCATE, which the user of the API may not do. Documents and changes of owner first: they point at claims and
    // people. The files stay in the store, as made-up uploads nothing points at any more.
    for (const table of ["documents", "claim_assignments", "claims", "policies", "people", "tenants"]) await query(`DELETE FROM ${table}`);
    const tenants = makeTenants(size);
    await insert(query, "tenants", { id: "integer", name: "text" }, tenants);
    const people = makePeople(tenants);
    await insert(
      query,
      "people",
      { id: "integer", tenant_id: "integer", email: "text", name: "text", role: "text" },
      people.map((person) => ({ id: person.id, tenant_id: person.tenantId, email: person.email, name: person.name, role: person.role })),
    );
    counts.people = people.length;
    for (const tenant of tenants) {
      const own = people.filter((person) => person.tenantId === tenant.id);
      const { policies, claims, assignments } = makePolicies(tenant, size, filersOf(own), ownersOf(own), assignersOf(own)[0]);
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
        {
          id: "integer",
          tenant_id: "integer",
          policy_id: "integer",
          status: "text",
          description: "text",
          amount_cents: "integer",
          reported_on: "date",
          channel: "text",
          decided_on: "date",
          filed_by: "integer",
          owner_id: "integer",
        },
        claims.map((claim) => ({
          id: claim.id,
          tenant_id: claim.tenantId,
          policy_id: claim.policyId,
          status: claim.status,
          description: claim.description,
          amount_cents: claim.amountCents,
          reported_on: claim.reportedOn,
          channel: claim.channel,
          decided_on: claim.decidedOn,
          filed_by: claim.filedBy,
          owner_id: claim.ownerId,
        })),
      );
      await insert(
        query,
        "claim_assignments",
        { id: "integer", tenant_id: "integer", claim_id: "integer", owner_id: "integer", assigned_by: "integer", assigned_at: "timestamptz" },
        assignments.map((assignment) => ({
          id: assignment.id,
          tenant_id: assignment.tenantId,
          claim_id: assignment.claimId,
          owner_id: assignment.ownerId,
          assigned_by: assignment.assignedBy,
          assigned_at: assignment.assignedAt,
        })),
      );
      counts.policies += policies.length;
      counts.claims += claims.length;
      counts.assignments += assignments.length;
    }
    // The seed gives its own claim ids, so the next claim a person files gets the one after the highest.
    await query("SELECT setval('claims_id_seq', coalesce(max(id), 0) + 1, false) FROM claims");
    await query("SELECT setval('claim_assignments_id_seq', coalesce(max(id), 0) + 1, false) FROM claim_assignments");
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
