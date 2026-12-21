ALTER TABLE "people" ADD COLUMN "role" text DEFAULT 'handler' NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_role" CHECK ("people"."role" IN ('handler', 'adjuster', 'manager', 'admin'));--> statement-breakpoint
-- Databases that are already filled give the made-up people of apps/api/src/auth/made-up-people.json their roles, each only in its own organisation.
UPDATE "people" SET "role" = 'manager' WHERE "id" = 1 AND "email" = 'jordan@example.com' AND "tenant_id" = 1;--> statement-breakpoint
UPDATE "people" SET "role" = 'manager' WHERE "id" = 2 AND "email" = 'riley@example.com' AND "tenant_id" = 2;--> statement-breakpoint
UPDATE "people" SET "role" = 'handler' WHERE "id" = 3 AND "email" = 'avery@example.com' AND "tenant_id" = 1;--> statement-breakpoint
UPDATE "people" SET "role" = 'adjuster' WHERE "id" = 4 AND "email" = 'morgan@example.com' AND "tenant_id" = 1;--> statement-breakpoint
UPDATE "people" SET "role" = 'admin' WHERE "id" = 5 AND "email" = 'quinn@example.com' AND "tenant_id" = 1;--> statement-breakpoint
UPDATE "people" SET "role" = 'handler' WHERE "id" = 6 AND "email" = 'taylor@example.com' AND "tenant_id" = 2;--> statement-breakpoint
UPDATE "people" SET "role" = 'adjuster' WHERE "id" = 7 AND "email" = 'casey@example.com' AND "tenant_id" = 2;--> statement-breakpoint
UPDATE "people" SET "role" = 'admin' WHERE "id" = 8 AND "email" = 'drew@example.com' AND "tenant_id" = 2;
