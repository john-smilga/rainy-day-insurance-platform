CREATE TABLE "claims" (
	"id" integer PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"policy_id" integer NOT NULL,
	"status" text NOT NULL,
	"description" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"reported_on" date NOT NULL,
	CONSTRAINT "claims_status" CHECK ("claims"."status" IN ('open', 'in review', 'approved', 'rejected')),
	CONSTRAINT "claims_amount_cents" CHECK ("claims"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "policies" (
	"id" integer PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"policy_number" text NOT NULL,
	"product" text NOT NULL,
	"holder_name" text NOT NULL,
	"monthly_premium_cents" integer NOT NULL,
	"starts_on" date NOT NULL,
	CONSTRAINT "policies_policy_number_unique" UNIQUE("policy_number"),
	CONSTRAINT "policies_tenant_id_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "policies_product" CHECK ("policies"."product" IN ('home', 'auto', 'travel', 'pet')),
	CONSTRAINT "policies_monthly_premium_cents" CHECK ("policies"."monthly_premium_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "tenants_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_policy" FOREIGN KEY ("tenant_id","policy_id") REFERENCES "public"."policies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claims_tenant_id_policy_id" ON "claims" USING btree ("tenant_id","policy_id");