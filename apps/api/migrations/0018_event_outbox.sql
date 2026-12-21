CREATE TABLE "event_consumer_requirement" (
	"id" integer PRIMARY KEY NOT NULL,
	"handlers_version" integer NOT NULL,
	"last_excluded_outbox_id" bigint NOT NULL,
	"set_at" timestamp with time zone NOT NULL,
	CONSTRAINT "event_consumer_requirement_one_row" CHECK ("event_consumer_requirement"."id" = 1),
	CONSTRAINT "event_consumer_requirement_handlers_version" CHECK ("event_consumer_requirement"."handlers_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "event_outbox" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "event_outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"event_id" uuid NOT NULL,
	"audit_id" bigint NOT NULL,
	"tenant_id" integer NOT NULL,
	"claim_id" integer,
	"type" text NOT NULL,
	"version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	CONSTRAINT "event_outbox_event_id" UNIQUE("event_id"),
	CONSTRAINT "event_outbox_type" CHECK ("event_outbox"."type" ~ '^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$'),
	CONSTRAINT "event_outbox_version" CHECK ("event_outbox"."version" >= 1),
	CONSTRAINT "event_outbox_payload" CHECK (jsonb_typeof("event_outbox"."payload") = 'object'),
	CONSTRAINT "event_outbox_attempts" CHECK ("event_outbox"."attempts" >= 0),
	CONSTRAINT "event_outbox_last_error" CHECK (char_length("event_outbox"."last_error") BETWEEN 1 AND 100)
);
--> statement-breakpoint
CREATE TABLE "event_outbox_start" (
	"id" integer PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_audit_before" bigint NOT NULL,
	CONSTRAINT "event_outbox_start_one_row" CHECK ("event_outbox_start"."id" = 1)
);
--> statement-breakpoint
CREATE INDEX "event_outbox_audit_id" ON "event_outbox" USING btree ("audit_id");--> statement-breakpoint
CREATE INDEX "event_outbox_unpublished" ON "event_outbox" USING btree ("id") WHERE "event_outbox"."published_at" IS NULL;--> statement-breakpoint
-- Hand-written from here on: Drizzle does not model triggers or functions. The tables are new and empty.
-- Lets reads through but makes every write of the history wait until this migration commits, so no row of the history
-- can fall between the starting point below and the trigger.
LOCK TABLE "audit_log" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- From here on every row of the history above the highest one now has its event. No events are made for older rows.
INSERT INTO "event_outbox_start" ("id", "started_at", "last_audit_before")
SELECT 1, clock_timestamp(), coalesce(max("id"), 0) FROM "audit_log";--> statement-breakpoint
-- The first handlers need nothing older left alone.
INSERT INTO "event_consumer_requirement" ("id", "handlers_version", "last_excluded_outbox_id", "set_at") VALUES (1, 1, 0, clock_timestamp());--> statement-breakpoint
-- Writes the event of one new row of the history: its ids and the kind of change, never the values. The moment is
-- written in UTC, whatever the time zone of the session. The big id goes as text, which no reader turns into a number
-- that loses digits. Owned by the main user, with a fixed search path, and only run by the trigger below. A failure here
-- undoes the change itself, so a change never commits without its event.
CREATE FUNCTION public.audit_log_outbox()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  new_event uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.event_outbox (event_id, audit_id, tenant_id, claim_id, type, version, payload, occurred_at)
  VALUES (
    new_event, NEW.id, NEW.tenant_id, NEW.claim_id, NEW.action, 1,
    jsonb_build_object(
      'id', new_event,
      'type', NEW.action,
      'version', 1,
      'occurredAt', to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'tenantId', NEW.tenant_id,
      'claimId', NEW.claim_id,
      'entity', jsonb_build_object('type', NEW.entity_type, 'id', NEW.entity_id),
      'actor', jsonb_build_object('type', NEW.actor_type, 'id', NEW.actor_id),
      'auditId', NEW.id::text,
      'requestId', NEW.request_id
    ),
    NEW.occurred_at
  );
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Nobody else may call it, so the API's user cannot invent an event.
REVOKE EXECUTE ON FUNCTION public.audit_log_outbox() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "audit_log_outbox" AFTER INSERT ON "audit_log" FOR EACH ROW EXECUTE FUNCTION public.audit_log_outbox();
