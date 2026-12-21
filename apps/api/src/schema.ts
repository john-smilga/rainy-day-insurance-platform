// The tables. After a change here, "pnpm db:generate" writes the next file in migrations.

import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const tenants = pgTable("tenants", {
  id: integer().primaryKey(),
  name: text().notNull().unique(),
});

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
  },
  (table) => [
    unique("policies_tenant_id_id").on(table.tenantId, table.id),
    check("policies_product", sql`${table.product} IN ('home', 'auto', 'travel', 'pet')`),
    check("policies_monthly_premium_cents", sql`${table.monthlyPremiumCents} > 0`),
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
  },
  (table) => [
    // A claim names its tenant too, and the database checks that it is the tenant of the policy.
    foreignKey({ name: "claims_policy", columns: [table.tenantId, table.policyId], foreignColumns: [policies.tenantId, policies.id] }),
    // The person who filed it belongs to the tenant of the claim.
    foreignKey({ name: "claims_filed_by", columns: [table.tenantId, table.filedBy], foreignColumns: [people.tenantId, people.id] }),
    // Lets the documents of a claim name its tenant, which the database then checks.
    unique("claims_tenant_id_id").on(table.tenantId, table.id),
    index("claims_tenant_id_policy_id").on(table.tenantId, table.policyId),
    // The list of an organisation's claims, newest first.
    index("claims_tenant_id_reported_on_id").on(table.tenantId, table.reportedOn.desc().nullsFirst(), table.id.desc().nullsFirst()),
    check("claims_status", sql`${table.status} IN ('open', 'in review', 'approved', 'rejected')`),
    check("claims_channel", sql`${table.channel} IN ('web', 'phone', 'agent')`),
    check("claims_decided_on", sql`${table.decidedOn} >= ${table.reportedOn}`),
    check("claims_amount_cents", sql`${table.amountCents} > 0`),
    check("claims_decision_note", sql`char_length(${table.decisionNote}) <= 1000`),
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
    // The list of a claim's documents, newest first.
    index("documents_tenant_id_claim_id_created_at").on(table.tenantId, table.claimId, table.createdAt.desc()),
    check("documents_content_type", sql`${table.contentType} IN ('application/pdf', 'image/webp')`),
    check("documents_size_bytes", sql`${table.sizeBytes} > 0 AND ${table.sizeBytes} <= 10485760`),
    check("documents_file_name", sql`char_length(${table.fileName}) BETWEEN 1 AND 200`),
  ],
);
