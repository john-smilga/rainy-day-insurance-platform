ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_id" UNIQUE("tenant_id","id");--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" integer NOT NULL,
	"claim_id" integer NOT NULL,
	"file_name" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_by" integer NOT NULL,
	CONSTRAINT "documents_content_type" CHECK ("documents"."content_type" IN ('application/pdf', 'image/webp')),
	CONSTRAINT "documents_size_bytes" CHECK ("documents"."size_bytes" > 0 AND "documents"."size_bytes" <= 10485760),
	CONSTRAINT "documents_file_name" CHECK (char_length("documents"."file_name") BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_people_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_claim" FOREIGN KEY ("tenant_id","claim_id") REFERENCES "public"."claims"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_tenant_id_claim_id_created_at" ON "documents" USING btree ("tenant_id","claim_id","created_at" DESC NULLS LAST);