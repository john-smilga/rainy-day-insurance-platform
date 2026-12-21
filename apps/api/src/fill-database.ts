import {
  type AuditEntry,
  assignersOf,
  filersOf,
  makeAuditEntries,
  makeConditions,
  makeNotes,
  makePeople,
  makePolicies,
  makeTemplates,
  makeTenants,
  ownersOf,
  type Size,
} from "./made-up-data.js";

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
  conditions: number;
  templates: number;
  notes: number;
  auditEntries: number;
}

/**
 * The triggers that write the history and its events, and the guards of the conditions and of the links of documents.
 * The seed turns them off and writes its own rows: seeded conditions of decided claims are already in their end state,
 * and the seed writes their history itself. Its history never becomes events, so a fill never sends anything about
 * made-up past changes. It makes no links, as it has no documents, so the evidence steps are off with them. The
 * triggers that set the deadlines, the version of the incident facts and the stage, the guard of approvals, the
 * version of library entries and the guard that refuses a change of a note stay on: the seed only inserts claims,
 * entries and notes.
 */
const AUDIT_TRIGGERS = [
  ["claims", "audit_claims_insert"],
  ["claims", "audit_claims_update"],
  ["documents", "audit_documents_insert"],
  ["claim_conditions", "audit_claim_conditions_insert"],
  ["claim_conditions", "audit_claim_conditions_update"],
  ["claim_conditions", "claim_conditions_guard"],
  ["condition_templates", "audit_condition_templates_insert"],
  ["condition_templates", "audit_condition_templates_update"],
  ["condition_documents", "audit_condition_documents_insert"],
  ["condition_documents", "audit_condition_documents_update"],
  ["condition_documents", "condition_documents_guard"],
  ["condition_documents", "condition_documents_step_insert"],
  ["condition_documents", "condition_documents_step_update"],
  ["claim_notes", "audit_claim_notes_insert"],
  ["audit_log", "audit_log_outbox"],
] as const;

async function insertAuditEntries(query: Query, entries: readonly AuditEntry[], timed: boolean): Promise<void> {
  const columns: Record<string, string> = {
    tenant_id: "integer",
    actor_type: "text",
    actor_id: "integer",
    action: "text",
    entity_type: "text",
    entity_id: "text",
    claim_id: "integer",
    old_values: "jsonb",
    new_values: "jsonb",
    ...(timed ? { occurred_at: "timestamptz" } : {}),
  };
  await insert(
    query,
    "audit_log",
    columns,
    entries.map((entry) => ({
      tenant_id: entry.tenantId,
      actor_type: entry.actorType,
      actor_id: entry.actorId,
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      claim_id: entry.claimId,
      old_values: entry.oldValues,
      new_values: entry.newValues,
      ...(timed ? { occurred_at: entry.occurredAt } : {}),
    })),
  );
}

/**
 * Empties the tables and the history and fills them, with a history of its own. All or nothing: turning the triggers
 * off and moving the numbers are part of the transaction too, and other connections wait for it instead of writing
 * without history.
 */
export async function fillDatabase(query: Query, size: Size): Promise<Counts> {
  const counts: Counts = { tenants: size.tenants, people: 0, policies: 0, claims: 0, assignments: 0, conditions: 0, templates: 0, notes: 0, auditEntries: 0 };
  await query("BEGIN");
  try {
    for (const [table, trigger] of AUDIT_TRIGGERS) await query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
    await query("TRUNCATE audit_log RESTART IDENTITY");
    // The events go with the history, but their numbers go on: an id of the outbox is never given twice, so a starting
    // point written as one stays right across fills.
    await query("TRUNCATE event_outbox");
    // The seed signs in as the main user, the only one who may empty tables and the history. Links of documents first,
    // then documents, changes of owner, conditions and notes: they point at claims, people and library entries. The
    // files stay in the store, as made-up uploads nothing points at any more.
    for (const table of ["condition_documents", "documents", "claim_assignments", "claim_conditions", "condition_templates", "claim_notes", "claims", "policies", "people", "tenants"]) {
      await query(`DELETE FROM ${table}`);
    }
    const tenants = makeTenants(size);
    await insert(
      query,
      "tenants",
      { id: "integer", name: "text", assign_within_days: "integer", decide_within_days: "integer" },
      tenants.map((tenant) => ({ id: tenant.id, name: tenant.name, assign_within_days: tenant.assignWithinDays, decide_within_days: tenant.decideWithinDays })),
    );
    const people = makePeople(tenants);
    await insert(
      query,
      "people",
      { id: "integer", tenant_id: "integer", email: "text", name: "text", role: "text" },
      people.map((person) => ({ id: person.id, tenant_id: person.tenantId, email: person.email, name: person.name, role: person.role })),
    );
    counts.people = people.length;
    const library = makeTemplates(tenants, people);
    let lastClaim = 0;
    let lastAssignment = 0;
    let lastCondition = 0;
    let lastTemplate = 0;
    let lastNote = 0;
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
          cover_limit_cents: "integer",
          deductible_cents: "integer",
        },
        policies.map((policy) => ({
          id: policy.id,
          tenant_id: policy.tenantId,
          policy_number: policy.policyNumber,
          product: policy.product,
          holder_name: policy.holderName,
          monthly_premium_cents: policy.monthlyPremiumCents,
          starts_on: policy.startsOn,
          cover_limit_cents: policy.coverLimitCents,
          deductible_cents: policy.deductibleCents,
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
          incident_on: "date",
          incident_place: "text",
          cause: "text",
          stage: "text",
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
          incident_on: claim.incidentOn,
          incident_place: claim.incidentPlace,
          cause: claim.cause,
          stage: claim.stage,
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
      const templates = library.filter((template) => template.tenantId === tenant.id);
      await insert(
        query,
        "condition_templates",
        {
          id: "integer",
          tenant_id: "integer",
          title: "text",
          reason: "text",
          blocking: "boolean",
          due_in_days: "integer",
          active: "boolean",
          created_at: "timestamptz",
          version: "integer",
        },
        templates.map((template) => ({
          id: template.id,
          tenant_id: template.tenantId,
          title: template.title,
          reason: template.reason,
          blocking: template.blocking,
          due_in_days: template.dueInDays,
          active: template.active,
          created_at: template.createdAt,
          version: 1,
        })),
      );
      const conditions = makeConditions(claims, own, templates);
      await insert(
        query,
        "claim_conditions",
        {
          id: "integer",
          tenant_id: "integer",
          claim_id: "integer",
          title: "text",
          reason: "text",
          blocking: "boolean",
          owner_id: "integer",
          due_on: "date",
          status: "text",
          status_note: "text",
          created_by: "integer",
          created_at: "timestamptz",
          version: "integer",
          template_id: "integer",
          evidence_count: "integer",
        },
        conditions.map((condition) => ({
          id: condition.id,
          tenant_id: condition.tenantId,
          claim_id: condition.claimId,
          title: condition.title,
          reason: condition.reason,
          blocking: condition.blocking,
          owner_id: condition.ownerId,
          due_on: condition.dueOn,
          status: condition.status,
          status_note: condition.statusNote,
          created_by: condition.createdBy,
          created_at: condition.createdAt,
          version: condition.version,
          template_id: condition.templateId,
          // The seed links no documents.
          evidence_count: 0,
        })),
      );
      const notes = makeNotes(claims, own);
      await insert(
        query,
        "claim_notes",
        { id: "integer", tenant_id: "integer", claim_id: "integer", author_id: "integer", body: "text", corrects_id: "integer", created_at: "timestamptz" },
        notes.map((note) => ({
          id: note.id,
          tenant_id: note.tenantId,
          claim_id: note.claimId,
          author_id: note.authorId,
          body: note.body,
          corrects_id: note.correctsId,
          created_at: note.createdAt,
        })),
      );
      counts.policies += policies.length;
      counts.claims += claims.length;
      counts.assignments += assignments.length;
      counts.conditions += conditions.length;
      counts.templates += templates.length;
      counts.notes += notes.length;
      // The tenant's history right after its rows, so the ids follow the tenants. The rows without a moment come last in
      // each tenant, so the order holds when they go in apart.
      const entries = makeAuditEntries(claims, assignments, conditions, templates, notes);
      await insertAuditEntries(query, entries.filter((entry) => entry.occurredAt !== null), true);
      await insertAuditEntries(query, entries.filter((entry) => entry.occurredAt === null), false);
      counts.auditEntries += entries.length;
      lastClaim = claims.reduce((highest, claim) => Math.max(highest, claim.id), lastClaim);
      lastAssignment = assignments.reduce((highest, assignment) => Math.max(highest, assignment.id), lastAssignment);
      lastCondition = conditions.reduce((highest, condition) => Math.max(highest, condition.id), lastCondition);
      lastTemplate = templates.reduce((highest, template) => Math.max(highest, template.id), lastTemplate);
      lastNote = notes.reduce((highest, note) => Math.max(highest, note.id), lastNote);
    }
    // From now on the triggers record every change: every row above the seed's own, every claim above the highest.
    await query(
      `INSERT INTO audit_log_start (id, started_at, last_claim_before, last_audit_before)
       SELECT 1, now(), $1, (SELECT coalesce(max(id), 0) FROM audit_log)
       ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, last_claim_before = excluded.last_claim_before, last_audit_before = excluded.last_audit_before`,
      [lastClaim],
    );
    // Every row of the history above the seed's own will have its event.
    await query(
      `INSERT INTO event_outbox_start (id, started_at, last_audit_before)
       SELECT 1, now(), (SELECT coalesce(max(id), 0) FROM audit_log)
       ON CONFLICT (id) DO UPDATE SET started_at = excluded.started_at, last_audit_before = excluded.last_audit_before`,
    );
    // The seed gives its own ids, so the next claim a person files gets the one after the highest. A restart, unlike
    // setval, is undone with the transaction. PostgreSQL takes no parameters here; both are whole numbers made here.
    await query(`ALTER SEQUENCE claims_id_seq RESTART WITH ${lastClaim + 1}`);
    await query(`ALTER SEQUENCE claim_assignments_id_seq RESTART WITH ${lastAssignment + 1}`);
    await query(`ALTER SEQUENCE claim_conditions_id_seq RESTART WITH ${lastCondition + 1}`);
    await query(`ALTER SEQUENCE condition_templates_id_seq RESTART WITH ${lastTemplate + 1}`);
    await query("ALTER SEQUENCE condition_documents_id_seq RESTART WITH 1");
    await query(`ALTER SEQUENCE claim_notes_id_seq RESTART WITH ${lastNote + 1}`);
    for (const [table, trigger] of AUDIT_TRIGGERS) await query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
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
