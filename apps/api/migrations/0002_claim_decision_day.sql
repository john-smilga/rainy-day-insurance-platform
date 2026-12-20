ALTER TABLE "claims" ADD COLUMN "decided_on" date;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_decided_on" CHECK ("claims"."decided_on" >= "claims"."reported_on");