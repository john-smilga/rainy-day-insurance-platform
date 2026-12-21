ALTER TABLE "claims" ADD COLUMN "decided_by" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_decided_by_people_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_decision_note" CHECK (char_length("claims"."decision_note") <= 1000);