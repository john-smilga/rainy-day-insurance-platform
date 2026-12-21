ALTER TABLE "people" ADD CONSTRAINT "people_tenant_id_id" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "filed_by" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_filed_by" FOREIGN KEY ("tenant_id","filed_by") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Databases that are already filled get the newer made-up people of apps/api/src/auth/made-up-people.json, each only where its organisation exists.
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 3, "id", 'avery@example.com', 'Avery Example' FROM "tenants" WHERE "id" = 1 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 4, "id", 'morgan@example.com', 'Morgan Example' FROM "tenants" WHERE "id" = 1 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 5, "id", 'quinn@example.com', 'Quinn Example' FROM "tenants" WHERE "id" = 1 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 6, "id", 'taylor@example.com', 'Taylor Example' FROM "tenants" WHERE "id" = 2 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 7, "id", 'casey@example.com', 'Casey Example' FROM "tenants" WHERE "id" = 2 ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "people" ("id", "tenant_id", "email", "name") SELECT 8, "id", 'drew@example.com', 'Drew Example' FROM "tenants" WHERE "id" = 2 ON CONFLICT DO NOTHING;
