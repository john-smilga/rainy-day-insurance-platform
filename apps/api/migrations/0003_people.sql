CREATE TABLE "people" (
	"id" integer PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "people_email_unique" UNIQUE("email"),
	CONSTRAINT "people_email" CHECK ("people"."email" = lower("people"."email"))
);
--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Databases that are already filled get the two made-up people of apps/api/src/auth/made-up-people.json, each only where its organisation exists.
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 1, "id", 'jordan@example.com', 'Jordan Example' FROM "tenants" WHERE "id" = 1 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 2, "id", 'riley@example.com', 'Riley Example' FROM "tenants" WHERE "id" = 2 ON CONFLICT DO NOTHING;
