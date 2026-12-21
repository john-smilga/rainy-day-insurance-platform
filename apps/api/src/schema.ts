// The tables. After a change here, "pnpm db:generate" writes the next file in migrations.

import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const tenants = pgTable(
  "tenants",
  {
    id: integer().primaryKey(),
    name: text().notNull().unique(),
    // The organisation's handling deadlines in days from the report day. Empty for the defaults of 0011_claim_file.sql.
    assignWithinDays: integer("assign_within_days"),
    decideWithinDays: integer("decide_within_days"),
  },
  (table) => [
    check("tenants_assign_within_days", sql`${table.assignWithinDays} BETWEEN 1 AND 365`),
    check("tenants_decide_within_days", sql`${table.decideWithinDays} BETWEEN 1 AND 365`),
  ],
);

export const policies = pgTable(
  "policies",
  {
    id: integer().primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id),
    policyNumber: text("policy_number").notNull().unique(),
    product: text().notNull(),
    holderName: text("holder_name").notNull(),
    monthlyPremiumCents: integer("monthly_premium_cents").notNull(),
    startsOn: date("starts_on").notNull(),
    // What the policy pays at most for one claim, and what the holder pays first.
    coverLimitCents: integer("cover_limit_cents"),
    deductibleCents: integer("deductible_cents"),
  },
  (table) => [
    unique("policies_tenant_id_id").on(table.tenantId, table.id),
    check("policies_product", sql`${table.product} IN ('home', 'auto', 'travel', 'pet')`),
    check("policies_monthly_premium_cents", sql`${table.monthlyPremiumCents} > 0`),
    // Both empty or both set, with a deductible below the limit.
    check(
      "policies_cover",
      // Each side says NOT NULL itself: a comparison with an empty value is unknown, which a check lets through.
      sql`(${table.coverLimitCents} IS NULL AND ${table.deductibleCents} IS NULL) OR (${table.coverLimitCents} IS NOT NULL AND ${table.deductibleCents} IS NOT NULL AND ${table.coverLimitCents} > 0 AND ${table.deductibleCents} >= 0 AND ${table.deductibleCents} < ${table.coverLimitCents})`,
    ),
  ],
);

/** The people who sign in, each in one organisation. The email is the one of their ID token, in lower case. */
export const people = pgTable(
  "people",
  {
    id: integer().primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id),
    email: text().notNull().unique(),
    name: text().notNull(),
    // The person's role in their organisation. What each role may do is in roles.ts.
    role: text().notNull().default("handler"),
  },
  (table) => [
    check("people_email", sql`${table.email} = lower(${table.email})`),
    // Lets a claim name the person who filed it together with its tenant, which the database then checks.
    unique("people_tenant_id_id").on(table.tenantId, table.id),
    check("people_role", sql`${table.role} IN ('handler', 'adjuster', 'manager', 'admin')`),
  ],
);

export const claims = pgTable(
  "claims",
  {
    // By default, so the seed can still give its own ids. It then moves the sequence past them.
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "claims_id_seq" }),
    tenantId: integer("tenant_id").notNull(),
    policyId: integer("policy_id").notNull(),
    status: text().notNull(),
    description: text().notNull(),
    amountCents: integer("amount_cents").notNull(),
    reportedOn: date("reported_on").notNull(),
    // How it was reported. Claims from before this column count as reported on the web.
    channel: text().notNull().default("web"),
    // Empty while nobody has decided, and for claims from before this column.
    decidedOn: date("decided_on"),
    // Who approved or rejected it. Empty while nobody has decided, and for claims decided before people could sign in.
    decidedBy: integer("decided_by").references(() => people.id),
    decisionNote: text("decision_note"),
    // Who filed it, a person of the same organisation. Empty for claims filed before this column.
    filedBy: integer("filed_by"),
    // The person who owns the claim now, a claims handler or adjuster of the same organisation. Empty while unassigned.
    ownerId: integer("owner_id"),
    // The facts of the loss: its day, its place and its cause. Empty for claims from before them.
    incidentOn: date("incident_on"),
    incidentPlace: text("incident_place"),
    cause: text(),
    // Counts the changes of the three facts above. Only the database moves it, by the trigger of 0011_claim_file.sql.
    detailsVersion: integer("details_version").notNull().default(1),
    // The day by which the claim should have an owner, and a decision. Set by the database when the claim is filed.
    assignBy: date("assign_by"),
    decideBy: date("decide_by"),
    // Where the claim is in its handling, apart from the decision status. Set by the database on filing and on a
    // decision, and moved by people only along the moves of 0012_claim_stages.sql.
    stage: text().notNull().default("filed"),
  },
  (table) => [
    // A claim names its tenant too, and the database checks that it is the tenant of the policy.
    foreignKey({ name: "claims_policy", columns: [table.tenantId, table.policyId], foreignColumns: [policies.tenantId, policies.id] }),
    // The person who filed it belongs to the tenant of the claim.
    foreignKey({ name: "claims_filed_by", columns: [table.tenantId, table.filedBy], foreignColumns: [people.tenantId, people.id] }),
    // The owner belongs to the tenant of the claim.
    foreignKey({ name: "claims_owner", columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
    // Lets the documents of a claim name its tenant, which the database then checks.
    unique("claims_tenant_id_id").on(table.tenantId, table.id),
    index("claims_tenant_id_policy_id").on(table.tenantId, table.policyId),
    // The list of an organisation's claims, newest first.
    index("claims_tenant_id_reported_on_id").on(table.tenantId, table.reportedOn.desc().nullsFirst(), table.id.desc().nullsFirst()),
    // The list of the claims of one owner, or of nobody, newest first.
    index("claims_tenant_id_owner_id_reported_on_id").on(table.tenantId, table.ownerId, table.reportedOn.desc().nullsFirst(), table.id.desc().nullsFirst()),
    // The list of the claims of one stage, newest first.
    index("claims_tenant_id_stage_reported_on_id").on(table.tenantId, table.stage, table.reportedOn.desc().nullsFirst(), table.id.desc().nullsFirst()),
    // The undecided claims of one owner, or of nobody, by decide-by date, for the task list.
    index("claims_undecided_tenant_id_owner_id_decide_by")
      .on(table.tenantId, table.ownerId, table.decideBy, table.id)
      .where(sql`${table.status} IN ('open', 'in review')`),
    check("claims_status", sql`${table.status} IN ('open', 'in review', 'approved', 'rejected')`),
    check("claims_channel", sql`${table.channel} IN ('web', 'phone', 'agent')`),
    check("claims_decided_on", sql`${table.decidedOn} >= ${table.reportedOn}`),
    check("claims_amount_cents", sql`${table.amountCents} > 0`),
    check("claims_decision_note", sql`char_length(${table.decisionNote}) <= 1000`),
    check("claims_incident_on", sql`${table.incidentOn} <= ${table.reportedOn}`),
    check("claims_incident_place", sql`char_length(${table.incidentPlace}) BETWEEN 1 AND 200`),
    check(
      "claims_cause",
      sql`${table.cause} IN ('storm', 'flood', 'water_leak', 'fire', 'theft', 'collision', 'accidental_damage', 'illness_or_injury', 'travel_disruption', 'lost_luggage', 'other')`,
    ),
    check("claims_details_version", sql`${table.detailsVersion} >= 1`),
    check("claims_stage", sql`${table.stage} IN ('filed', 'gathering_evidence', 'in_review', 'decided', 'paying', 'closed')`),
    // The stage fits the decision status: before a decision, one of the first three; after it, decided or later, and
    // paying only for an approved claim.
    check(
      "claims_stage_status",
      sql`(${table.status} IN ('open', 'in review') AND ${table.stage} IN ('filed', 'gathering_evidence', 'in_review')) OR (${table.status} = 'approved' AND ${table.stage} IN ('decided', 'paying', 'closed')) OR (${table.status} = 'rejected' AND ${table.stage} IN ('decided', 'closed'))`,
    ),
  ],
);

/** Each change of a claim's owner: from whom, to whom, by whom and when. Written in the same statement as the change. */
export const claimAssignments = pgTable(
  "claim_assignments",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "claim_assignments_id_seq" }),
    tenantId: integer("tenant_id").notNull(),
    claimId: integer("claim_id").notNull(),
    // Empty when the claim had no owner before.
    previousOwnerId: integer("previous_owner_id"),
    // Empty when the change took the owner away.
    ownerId: integer("owner_id"),
    assignedBy: integer("assigned_by").notNull(),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Each row names its tenant, and the database checks it against the claim and every person. A seed of an older API
    // deletes claims without knowing this table, so the rows go with their claim.
    foreignKey({ name: "claim_assignments_claim", columns: [table.tenantId, table.claimId], foreignColumns: [claims.tenantId, claims.id] }).onDelete("cascade"),
    foreignKey({ name: "claim_assignments_previous_owner", columns: [table.tenantId, table.previousOwnerId], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({ name: "claim_assignments_owner", columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({ name: "claim_assignments_assigned_by", columns: [table.tenantId, table.assignedBy], foreignColumns: [people.tenantId, people.id] }),
    // A row is always a real change.
    check("claim_assignments_change", sql`${table.previousOwnerId} IS DISTINCT FROM ${table.ownerId}`),
    // The latest change of a claim.
    index("claim_assignments_tenant_id_claim_id_assigned_at").on(table.tenantId, table.claimId, table.assignedAt.desc(), table.id.desc()),
  ],
);

/**
 * An organisation's library of standard conditions. Adding a condition to a claim can start from one: its values are
 * copied into the condition, which never reads the entry again, so a later change of the entry changes no condition.
 * The rules every writer keeps are in 0014_condition_library.sql.
 */
export const conditionTemplates = pgTable(
  "condition_templates",
  {
    // By default, so the seed can still give its own ids. It then moves the sequence past them.
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "condition_templates_id_seq" }),
    tenantId: integer("tenant_id").notNull(),
    // What is needed, and why, with the same limits as a condition.
    title: text().notNull(),
    reason: text().notNull(),
    blocking: boolean().notNull().default(true),
    // The default due date is the day of adding plus this many days; empty for none.
    dueInDays: integer("due_in_days"),
    // A turned-off entry stays in the library but is not offered when adding a condition.
    active: boolean().notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Counts the changes. Only the database moves it, so every change names the version the person saw.
    version: integer().notNull().default(1),
  },
  (table) => [
    // An older seed deletes organisations without knowing this table, so the entries go with their organisation.
    foreignKey({ name: "condition_templates_tenant", columns: [table.tenantId], foreignColumns: [tenants.id] }).onDelete("cascade"),
    // So a condition can name an entry of its own organisation only.
    unique("condition_templates_tenant_id_id").on(table.tenantId, table.id),
    // One entry per title in an organisation, whatever the letter case, active or not.
    uniqueIndex("condition_templates_tenant_id_title").on(table.tenantId, sql`lower(${table.title})`),
    // Counted in code points, as the API counts them.
    check("condition_templates_title", sql`char_length(${table.title}) BETWEEN 1 AND 120`),
    check("condition_templates_reason", sql`char_length(${table.reason}) BETWEEN 1 AND 1000`),
    check("condition_templates_due_in_days", sql`${table.dueInDays} BETWEEN 1 AND 365`),
    check("condition_templates_version", sql`${table.version} >= 1`),
  ],
);

/**
 * The conditions of a claim: what must be satisfied before it can be approved, who chases it and by when. Who may move
 * them is in roles.ts; the moves themselves, and the rules every writer keeps, are in 0013_claim_conditions.sql.
 */
export const claimConditions = pgTable(
  "claim_conditions",
  {
    // By default, so the seed can still give its own ids. It then moves the sequence past them.
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "claim_conditions_id_seq" }),
    tenantId: integer("tenant_id").notNull(),
    claimId: integer("claim_id").notNull(),
    // What is needed, such as a police report, and why.
    title: text().notNull(),
    reason: text().notNull(),
    // Whether it holds up the approval while it is open or received.
    blocking: boolean().notNull().default(true),
    // The person who chases it, or nobody.
    ownerId: integer("owner_id"),
    dueOn: date("due_on"),
    status: text().notNull().default("open"),
    // The note of the latest move of the status, if it had one.
    statusNote: text("status_note"),
    createdBy: integer("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Counts the changes. Only the database moves it, so every change names the version the person saw.
    version: integer().notNull().default(1),
    // The library entry it started from; its values were copied. Empty for a condition typed by hand.
    templateId: integer("template_id"),
    // The number of documents linked to it now. Only the database moves it, by the triggers of 0015_condition_evidence.sql,
    // so its version moves with every link and removal.
    evidenceCount: integer("evidence_count").notNull().default(0),
  },
  (table) => [
    // Each row names its tenant, and the database checks it against the claim and every person. A seed of an older API
    // deletes claims without knowing this table, so the rows go with their claim.
    foreignKey({ name: "claim_conditions_claim", columns: [table.tenantId, table.claimId], foreignColumns: [claims.tenantId, claims.id] }).onDelete("cascade"),
    foreignKey({ name: "claim_conditions_owner", columns: [table.tenantId, table.ownerId], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({ name: "claim_conditions_created_by", columns: [table.tenantId, table.createdBy], foreignColumns: [people.tenantId, people.id] }),
    // Only an entry of the condition's own organisation.
    foreignKey({ name: "claim_conditions_template", columns: [table.tenantId, table.templateId], foreignColumns: [conditionTemplates.tenantId, conditionTemplates.id] }),
    // The conditions of one claim, and the count of its open blocking ones. Unique, so a linked document can name its
    // condition together with the claim and the tenant, which the database then checks.
    unique("claim_conditions_tenant_id_claim_id_id_unique").on(table.tenantId, table.claimId, table.id),
    // The open conditions of one owner, by due date, for the task list.
    index("claim_conditions_open_tenant_id_owner_id_due_on").on(table.tenantId, table.ownerId, table.dueOn, table.id).where(sql`${table.status} = 'open'`),
    // Counted in code points, as the API counts them.
    check("claim_conditions_title", sql`char_length(${table.title}) BETWEEN 1 AND 120`),
    check("claim_conditions_reason", sql`char_length(${table.reason}) BETWEEN 1 AND 1000`),
    check("claim_conditions_status", sql`${table.status} IN ('open', 'received', 'cleared', 'waived')`),
    check("claim_conditions_status_note", sql`char_length(${table.statusNote}) BETWEEN 1 AND 1000`),
    // A waiver always says why, with more than spaces, tabs or newlines. A missing note counts as empty, as a check
    // that comes out unknown would pass.
    check("claim_conditions_waive_note", sql`${table.status} <> 'waived' OR coalesce(${table.statusNote}, '') ~ '[^[:space:]]'`),
    check("claim_conditions_due_on", sql`${table.dueOn} >= '2000-01-01'`),
    check("claim_conditions_version", sql`${table.version} >= 1`),
    check("claim_conditions_evidence_count", sql`${table.evidenceCount} >= 0`),
  ],
);

/** The files kept on a claim. The file itself is in the document store under a key made of the tenant, claim and id. */
export const documents = pgTable(
  "documents",
  {
    // Made by the API before the file is stored, so the file and its row share it.
    id: uuid().primaryKey(),
    tenantId: integer("tenant_id").notNull(),
    claimId: integer("claim_id").notNull(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    uploadedBy: integer("uploaded_by")
      .notNull()
      .references(() => people.id),
  },
  (table) => [
    // A document names its tenant too, and the database checks that it is the tenant of the claim.
    foreignKey({ name: "documents_claim", columns: [table.tenantId, table.claimId], foreignColumns: [claims.tenantId, claims.id] }),
    // Lets a link to a condition name the document together with its claim and tenant, which the database then checks.
    unique("documents_tenant_id_claim_id_id").on(table.tenantId, table.claimId, table.id),
    // The list of a claim's documents, newest first.
    index("documents_tenant_id_claim_id_created_at").on(table.tenantId, table.claimId, table.createdAt.desc()),
    check("documents_content_type", sql`${table.contentType} IN ('application/pdf', 'image/webp')`),
    check("documents_size_bytes", sql`${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 10485760`),
    check("documents_file_name", sql`char_length(${table.fileName}) BETWEEN 1 AND 200`),
  ],
);

/**
 * Which documents of a claim answer one of its conditions. A removed link stays, with who removed it and when, so the
 * evidence keeps its trail; linking the same document again makes a new row. The rules every writer keeps are in
 * 0015_condition_evidence.sql.
 */
export const conditionDocuments = pgTable(
  "condition_documents",
  {
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "condition_documents_id_seq" }),
    tenantId: integer("tenant_id").notNull(),
    claimId: integer("claim_id").notNull(),
    conditionId: integer("condition_id").notNull(),
    documentId: uuid("document_id").notNull(),
    linkedBy: integer("linked_by").notNull(),
    // Set by the database.
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    // Who removed the link and when, both empty while it holds. The moment is set by the database.
    unlinkedBy: integer("unlinked_by"),
    unlinkedAt: timestamp("unlinked_at", { withTimezone: true }),
  },
  (table) => [
    // The condition and the document name the same claim and tenant as the link, so the database itself refuses a link
    // across claims or organisations. A seed of an older API deletes documents and claims without knowing this table, so
    // the links go with them.
    foreignKey({
      name: "condition_documents_condition",
      columns: [table.tenantId, table.claimId, table.conditionId],
      foreignColumns: [claimConditions.tenantId, claimConditions.claimId, claimConditions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "condition_documents_document",
      columns: [table.tenantId, table.claimId, table.documentId],
      foreignColumns: [documents.tenantId, documents.claimId, documents.id],
    }).onDelete("cascade"),
    // Who linked and who removed it are of the link's organisation.
    foreignKey({ name: "condition_documents_linked_by", columns: [table.tenantId, table.linkedBy], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({ name: "condition_documents_unlinked_by", columns: [table.tenantId, table.unlinkedBy], foreignColumns: [people.tenantId, people.id] }),
    // Removed by someone at a moment, or neither. Each side says NOT NULL itself, as a check that comes out unknown passes.
    check(
      "condition_documents_unlinked",
      sql`(${table.unlinkedBy} IS NULL AND ${table.unlinkedAt} IS NULL) OR (${table.unlinkedBy} IS NOT NULL AND ${table.unlinkedAt} IS NOT NULL)`,
    ),
    // One live link per condition and document; a link removed and made again is a new row.
    uniqueIndex("condition_documents_live").on(table.tenantId, table.conditionId, table.documentId).where(sql`${table.unlinkedAt} IS NULL`),
    // The links of one condition.
    index("condition_documents_tenant_id_claim_id_condition_id").on(table.tenantId, table.claimId, table.conditionId),
  ],
);

/**
 * Staff notes on a claim, never changed and never shown to a customer. A mistake is fixed by a correction: a later note
 * that names the note it corrects. The rules every writer keeps are in 0017_claim_notes.sql.
 */
export const claimNotes = pgTable(
  "claim_notes",
  {
    // By default, so the seed can still give its own ids. It then moves the sequence past them.
    id: integer().primaryKey().generatedByDefaultAsIdentity({ name: "claim_notes_id_seq" }),
    // Not empty, said for each column: a composite foreign key with one empty column is not checked.
    tenantId: integer("tenant_id").notNull(),
    claimId: integer("claim_id").notNull(),
    // The person who wrote it, of the note's organisation.
    authorId: integer("author_id").notNull(),
    body: text().notNull(),
    // The earlier note of the same claim this one corrects. Empty for a note that corrects nothing.
    correctsId: integer("corrects_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // A seed of an older API deletes claims without knowing this table, so the notes go with their claim.
    foreignKey({ name: "claim_notes_claim", columns: [table.tenantId, table.claimId], foreignColumns: [claims.tenantId, claims.id] }).onDelete("cascade"),
    foreignKey({ name: "claim_notes_author", columns: [table.tenantId, table.authorId], foreignColumns: [people.tenantId, people.id] }),
    // A correction names a note of the same claim and organisation.
    foreignKey({
      name: "claim_notes_corrects",
      columns: [table.tenantId, table.claimId, table.correctsId],
      foreignColumns: [table.tenantId, table.claimId, table.id],
    }).onDelete("cascade"),
    // The key a correction points at, and the notes of one claim, newest first.
    unique("claim_notes_tenant_id_claim_id_id").on(table.tenantId, table.claimId, table.id),
    // Counted in code points, as the API counts them, with more than spaces, tabs or newlines.
    check("claim_notes_body", sql`char_length(${table.body}) BETWEEN 1 AND 2000`),
    check("claim_notes_body_text", sql`${table.body} ~ '[^[:space:]]'`),
    check("claim_notes_corrects_earlier", sql`${table.correctsId} < ${table.id}`),
  ],
);

/**
 * The history: one row for each change of a claim or a document. Triggers of the database write it in the same
 * transaction as the change, so a change never commits without its row. The API's user may only read it. No foreign
 * keys, because the history outlives what it describes.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    // For one claim, a higher id is always a later change: the change holds the claim's row lock while it takes the id.
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "audit_log_id_seq" }),
    // The organisation of the changed row.
    tenantId: integer("tenant_id").notNull(),
    // A person, the system, or unknown for a change whose author the API did not name.
    actorType: text("actor_type").notNull(),
    // The person's id for a person, empty otherwise.
    actorId: integer("actor_id"),
    action: text().notNull(),
    entityType: text("entity_type").notNull(),
    // A claim's number or a document's id, as text.
    entityId: text("entity_id").notNull(),
    // The claim the change belongs to, also for a document.
    claimId: integer("claim_id"),
    oldValues: jsonb("old_values"),
    newValues: jsonb("new_values"),
    // The id of the request, as in its log lines and its X-Request-Id. Empty outside a request.
    requestId: uuid("request_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "audit_log_actor",
      sql`(${table.actorType} = 'person' AND ${table.actorId} IS NOT NULL) OR (${table.actorType} IN ('system', 'unknown') AND ${table.actorId} IS NULL)`,
    ),
    // A format, not a list, so a new action needs no change of the table.
    check("audit_log_action", sql`${table.action} ~ '^[a-z]+(_[a-z]+)*\\.[a-z]+(_[a-z]+)*$'`),
    check("audit_log_entity_type", sql`${table.entityType} ~ '^[a-z]+(_[a-z]+)*$'`),
    check("audit_log_entity_id", sql`char_length(${table.entityId}) BETWEEN 1 AND 100`),
    check(
      "audit_log_values",
      sql`(${table.oldValues} IS NULL OR jsonb_typeof(${table.oldValues}) = 'object') AND (${table.newValues} IS NULL OR jsonb_typeof(${table.newValues}) = 'object') AND (${table.oldValues} IS NOT NULL OR ${table.newValues} IS NOT NULL)`,
    ),
    // The history of one claim, newest first.
    index("audit_log_tenant_id_claim_id_occurred_at_id").on(table.tenantId, table.claimId, table.occurredAt.desc(), table.id.desc()),
  ],
);

/**
 * Where the complete history begins: the highest claim id and the highest row of history before it, and the moment,
 * which is only shown. One row, set by the migration and the seed.
 */
export const auditLogStart = pgTable(
  "audit_log_start",
  {
    id: integer().primaryKey(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastClaimBefore: integer("last_claim_before").notNull(),
    // Every row above this one was written by a trigger. A change that waited for the migration's lock is among them,
    // although its moment can be earlier than the start.
    lastAuditBefore: bigint("last_audit_before", { mode: "number" }).notNull(),
  },
  (table) => [check("audit_log_start_one_row", sql`${table.id} = 1`)],
);

/**
 * The events of committed changes: one for each row of the history, written by a trigger on `audit_log` in the same
 * transaction as the change, so a change never commits without its event. A relay publishes them. An event holds ids and
 * the kind of change, never the changed values. No foreign keys, so neither a fill nor a deleted organisation is ever
 * held up by it. The rules every writer keeps are in 0018_event_outbox.sql.
 */
export const eventOutbox = pgTable(
  "event_outbox",
  {
    // The order of publishing. Never restarted, not even by the seed, so an id is never given twice.
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity({ name: "event_outbox_id_seq" }),
    // The event's own id, on which every consumer drops a second delivery.
    eventId: uuid("event_id").notNull(),
    // The row of the history it came from. Not unique: a fill restarts the ids of the history, not those of the events.
    auditId: bigint("audit_id", { mode: "number" }).notNull(),
    tenantId: integer("tenant_id").notNull(),
    // Empty for a change that belongs to no claim, such as one of the library.
    claimId: integer("claim_id"),
    // The action of the history row.
    type: text().notNull(),
    version: integer().notNull(),
    // The message exactly as it is sent.
    payload: jsonb().notNull(),
    // The moment of the history row.
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    // The code of the last failure to publish, never its message.
    lastError: text("last_error"),
  },
  (table) => [
    unique("event_outbox_event_id").on(table.eventId),
    index("event_outbox_audit_id").on(table.auditId),
    // What waits to be published, oldest first.
    index("event_outbox_unpublished").on(table.id).where(sql`${table.publishedAt} IS NULL`),
    check("event_outbox_type", sql`${table.type} ~ '^[a-z]+(_[a-z]+)*\\.[a-z]+(_[a-z]+)*$'`),
    check("event_outbox_version", sql`${table.version} >= 1`),
    check("event_outbox_payload", sql`jsonb_typeof(${table.payload}) = 'object'`),
    check("event_outbox_attempts", sql`${table.attempts} >= 0`),
    check("event_outbox_last_error", sql`char_length(${table.lastError}) BETWEEN 1 AND 100`),
  ],
);

/**
 * Where the events begin: every row of the history above `last_audit_before` has exactly one event. One row, set by the
 * migration and the seed; the moment is only shown.
 */
export const eventOutboxStart = pgTable(
  "event_outbox_start",
  {
    id: integer().primaryKey(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastAuditBefore: bigint("last_audit_before", { mode: "number" }).notNull(),
  },
  (table) => [check("event_outbox_start_one_row", sql`${table.id} = 1`)],
);

/**
 * What the database needs of the consumers of its events: the lowest version of their handlers, and the last event the
 * newest handlers leave alone. One row, written only by migrations; the seed leaves it as it is.
 */
export const eventConsumerRequirement = pgTable(
  "event_consumer_requirement",
  {
    id: integer().primaryKey(),
    handlersVersion: integer("handlers_version").notNull(),
    // An id of `event_outbox`: events up to it are older than the newest handlers.
    lastExcludedOutboxId: bigint("last_excluded_outbox_id", { mode: "number" }).notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("event_consumer_requirement_one_row", sql`${table.id} = 1`),
    check("event_consumer_requirement_handlers_version", sql`${table.handlersVersion} >= 1`),
  ],
);
