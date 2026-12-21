CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" integer NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" integer,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"claim_id" integer,
	"old_values" jsonb,
	"new_values" jsonb,
	"request_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor" CHECK (("audit_log"."actor_type" = 'person' AND "audit_log"."actor_id" IS NOT NULL) OR ("audit_log"."actor_type" IN ('system', 'unknown') AND "audit_log"."actor_id" IS NULL)),
	CONSTRAINT "audit_log_action" CHECK ("audit_log"."action" ~ '^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$'),
	CONSTRAINT "audit_log_entity_type" CHECK ("audit_log"."entity_type" ~ '^[a-z]+(_[a-z]+)*$'),
	CONSTRAINT "audit_log_entity_id" CHECK (char_length("audit_log"."entity_id") BETWEEN 1 AND 100),
	CONSTRAINT "audit_log_values" CHECK (("audit_log"."old_values" IS NULL OR jsonb_typeof("audit_log"."old_values") = 'object') AND ("audit_log"."new_values" IS NULL OR jsonb_typeof("audit_log"."new_values") = 'object') AND ("audit_log"."old_values" IS NOT NULL OR "audit_log"."new_values" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "audit_log_start" (
	"id" integer PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_claim_before" integer NOT NULL,
	"last_audit_before" bigint NOT NULL,
	CONSTRAINT "audit_log_start_one_row" CHECK ("audit_log_start"."id" = 1)
);
--> statement-breakpoint
CREATE INDEX "audit_log_tenant_id_claim_id_occurred_at_id" ON "audit_log" USING btree ("tenant_id","claim_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
-- Hand-written from here on: Drizzle does not model triggers or functions.
-- Lets reads through but makes every write to these tables wait until this migration commits, so no change of the old
-- API can fall between the copy below, the starting point and the triggers.
LOCK TABLE "claims", "documents", "claim_assignments" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- The owner history that exists already, as changes of owner by the person who made them, oldest first.
INSERT INTO "audit_log" ("tenant_id", "actor_type", "actor_id", "action", "entity_type", "entity_id", "claim_id", "old_values", "new_values", "occurred_at")
SELECT "tenant_id", 'person', "assigned_by", 'claim.owner_changed', 'claim', "claim_id"::text, "claim_id", jsonb_build_object('ownerId', "previous_owner_id"), jsonb_build_object('ownerId', "owner_id"), "assigned_at"
FROM "claim_assignments"
ORDER BY "claim_assignments"."assigned_at", "claim_assignments"."id";--> statement-breakpoint
-- The state of every claim when the history begins, so a later change can be compared with it.
INSERT INTO "audit_log" ("tenant_id", "actor_type", "actor_id", "action", "entity_type", "entity_id", "claim_id", "old_values", "new_values")
SELECT "tenant_id", 'system', NULL, 'claim.recorded', 'claim', "id"::text, "id", NULL, jsonb_build_object('status', "status", 'decisionNote', "decision_note", 'decidedOn', "decided_on", 'decidedById', "decided_by", 'ownerId', "owner_id")
FROM "claims"
ORDER BY "claims"."id";--> statement-breakpoint
-- Every document that exists when the history begins.
INSERT INTO "audit_log" ("tenant_id", "actor_type", "actor_id", "action", "entity_type", "entity_id", "claim_id", "old_values", "new_values")
SELECT "tenant_id", 'system', NULL, 'document.recorded', 'document', "id"::text, "claim_id", NULL, jsonb_build_object('fileName', "file_name", 'contentType', "content_type", 'sizeBytes', "size_bytes", 'uploadedById', "uploaded_by")
FROM "documents"
ORDER BY "documents"."created_at", "documents"."id";--> statement-breakpoint
-- From here on the triggers record every change: every row above the last one copied, every claim above the highest one
-- now. The moment is the real one, after the lock was taken, and only shown.
INSERT INTO "audit_log_start" ("id", "started_at", "last_claim_before", "last_audit_before")
SELECT 1, clock_timestamp(), (SELECT coalesce(max("id"), 0) FROM "claims"), (SELECT coalesce(max("id"), 0) FROM "audit_log");--> statement-breakpoint
-- Writes one row. The API names the person and the request in settings local to its transaction; without them the
-- row says unknown. Owned by the main user, with a fixed search path, and only callable by the triggers below.
CREATE FUNCTION public.audit_write(tenant integer, action_name text, entity_kind text, entity text, claim integer, old_data jsonb, new_data jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  kind text := nullif(current_setting('rainy_day.actor_type', true), '');
  actor_text text := nullif(current_setting('rainy_day.actor_id', true), '');
  request_text text := nullif(current_setting('rainy_day.request_id', true), '');
  actor integer;
BEGIN
  IF kind IS NULL THEN
    IF actor_text IS NOT NULL THEN
      RAISE EXCEPTION 'audit: an actor id needs an actor type';
    END IF;
    kind := 'unknown';
  ELSIF kind = 'person' THEN
    IF actor_text IS NULL OR actor_text !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'audit: a person needs a whole-number id';
    END IF;
    actor := actor_text::integer;
    IF NOT EXISTS (SELECT 1 FROM public.people WHERE people.tenant_id = tenant AND people.id = actor) THEN
      RAISE EXCEPTION 'audit: the person is not of this organisation';
    END IF;
  ELSIF kind = 'system' THEN
    IF actor_text IS NOT NULL THEN
      RAISE EXCEPTION 'audit: the system has no id';
    END IF;
  ELSE
    RAISE EXCEPTION 'audit: unknown actor type';
  END IF;
  IF request_text IS NOT NULL AND request_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'audit: the request id is not a uuid';
  END IF;
  INSERT INTO public.audit_log (tenant_id, actor_type, actor_id, action, entity_type, entity_id, claim_id, old_values, new_values, request_id)
  VALUES (tenant, kind, actor, action_name, entity_kind, entity, claim, old_data, new_data, request_text::uuid);
END;
$$;--> statement-breakpoint
-- A filed claim, with the values it was filed with.
CREATE FUNCTION public.audit_claim_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.audit_write(
    NEW.tenant_id, 'claim.filed', 'claim', NEW.id::text, NEW.id, NULL,
    jsonb_build_object('policyId', NEW.policy_id, 'status', NEW.status, 'description', NEW.description, 'amountCents', NEW.amount_cents, 'reportedOn', NEW.reported_on, 'channel', NEW.channel, 'filedById', NEW.filed_by)
  );
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- A decision and a change of owner, each with its old and new values. One update that changes both writes two rows.
CREATE FUNCTION public.audit_claim_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.status, OLD.decision_note, OLD.decided_on, OLD.decided_by) IS DISTINCT FROM (NEW.status, NEW.decision_note, NEW.decided_on, NEW.decided_by) THEN
    PERFORM public.audit_write(
      NEW.tenant_id, 'claim.decided', 'claim', NEW.id::text, NEW.id,
      jsonb_build_object('status', OLD.status, 'decisionNote', OLD.decision_note, 'decidedOn', OLD.decided_on, 'decidedById', OLD.decided_by),
      jsonb_build_object('status', NEW.status, 'decisionNote', NEW.decision_note, 'decidedOn', NEW.decided_on, 'decidedById', NEW.decided_by)
    );
  END IF;
  IF OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN
    PERFORM public.audit_write(
      NEW.tenant_id, 'claim.owner_changed', 'claim', NEW.id::text, NEW.id,
      jsonb_build_object('ownerId', OLD.owner_id),
      jsonb_build_object('ownerId', NEW.owner_id)
    );
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- An uploaded document, without the key of its file.
CREATE FUNCTION public.audit_document_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.audit_write(
    NEW.tenant_id, 'document.uploaded', 'document', NEW.id::text, NEW.claim_id, NULL,
    jsonb_build_object('fileName', NEW.file_name, 'contentType', NEW.content_type, 'sizeBytes', NEW.size_bytes, 'uploadedById', NEW.uploaded_by)
  );
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Nobody else may call them, so the API's user cannot invent a row.
REVOKE EXECUTE ON FUNCTION public.audit_write(integer, text, text, text, integer, jsonb, jsonb) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.audit_claim_insert() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.audit_claim_update() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.audit_document_insert() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "audit_claims_insert" AFTER INSERT ON "claims" FOR EACH ROW EXECUTE FUNCTION public.audit_claim_insert();--> statement-breakpoint
CREATE TRIGGER "audit_claims_update" AFTER UPDATE ON "claims" FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.audit_claim_update();--> statement-breakpoint
CREATE TRIGGER "audit_documents_insert" AFTER INSERT ON "documents" FOR EACH ROW EXECUTE FUNCTION public.audit_document_insert();
