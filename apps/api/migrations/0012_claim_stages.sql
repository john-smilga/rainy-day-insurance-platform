ALTER TABLE "claims" ADD COLUMN "stage" text DEFAULT 'filed' NOT NULL;--> statement-breakpoint
CREATE INDEX "claims_tenant_id_stage_reported_on_id" ON "claims" USING btree ("tenant_id","stage","reported_on" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_stage" CHECK ("claims"."stage" IN ('filed', 'gathering_evidence', 'in_review', 'decided', 'paying', 'closed'));--> statement-breakpoint
-- Hand-written from here on: Drizzle does not model triggers or functions. The ALTER TABLE "claims" above holds the
-- table's lock until this migration commits, so no write of the old API falls between the backfill, the trigger and the
-- new audit function. 0010_audit_log.sql and 0011_claim_file.sql stay as they are.
-- The stage of the claims that are already there, from their status. Paying and closed are never guessed. The audit
-- function of 0011 runs and writes nothing: neither a decision, an owner nor an incident fact changes.
UPDATE "claims" SET "stage" = CASE "status" WHEN 'in review' THEN 'in_review' WHEN 'approved' THEN 'decided' WHEN 'rejected' THEN 'decided' END WHERE "status" <> 'open';--> statement-breakpoint
-- Generated above, moved here: it holds only once the decided claims have their stage.
ALTER TABLE "claims" ADD CONSTRAINT "claims_stage_status" CHECK (("claims"."status" IN ('open', 'in review') AND "claims"."stage" IN ('filed', 'gathering_evidence', 'in_review')) OR ("claims"."status" = 'approved' AND "claims"."stage" IN ('decided', 'paying', 'closed')) OR ("claims"."status" = 'rejected' AND "claims"."stage" IN ('decided', 'closed')));--> statement-breakpoint
-- A decision is final: its status, note, day and decider never change. It moves the claim to decided, whoever writes
-- it. Any other change of the stage must be one of the moves below, from the stage before the update, with the status
-- before the update where a move needs one. The moves are those of STAGE_MOVES in src/stages.ts, in the same order. It
-- reads nothing.
CREATE FUNCTION public.claim_stage()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected') AND (
    NEW.status IS DISTINCT FROM OLD.status
    OR NEW.decision_note IS DISTINCT FROM OLD.decision_note
    OR NEW.decided_on IS DISTINCT FROM OLD.decided_on
    OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'claims: a decision cannot change';
  END IF;
  IF OLD.status IN ('open', 'in review') AND NEW.status IN ('approved', 'rejected') THEN
    NEW.stage := 'decided';
  ELSIF NEW.stage IS DISTINCT FROM OLD.stage AND NOT EXISTS (
    SELECT 1
    FROM (VALUES
      ('filed', 'gathering_evidence', NULL::text),
      ('filed', 'in_review', NULL::text),
      ('gathering_evidence', 'in_review', NULL::text),
      ('in_review', 'gathering_evidence', NULL::text),
      ('decided', 'paying', 'approved'),
      ('decided', 'closed', 'rejected'),
      ('paying', 'closed', NULL::text)
    ) AS moves (from_stage, to_stage, needed_status)
    WHERE moves.from_stage = OLD.stage AND moves.to_stage = NEW.stage AND (moves.needed_status IS NULL OR moves.needed_status = OLD.status)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'claims: this change of stage is not allowed';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.claim_stage() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "claims_stage" BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_stage();--> statement-breakpoint
-- A decision, a change of owner, a change of the incident facts and a move of the stage, each with its old and new
-- values. The first three blocks are those of 0011. A decision also moves the stage, so it writes two rows.
CREATE OR REPLACE FUNCTION public.audit_claim_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_data jsonb;
  new_data jsonb;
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
  IF (OLD.incident_on, OLD.incident_place, OLD.cause) IS DISTINCT FROM (NEW.incident_on, NEW.incident_place, NEW.cause) THEN
    old_data := '{}'::jsonb;
    new_data := '{}'::jsonb;
    IF OLD.incident_on IS DISTINCT FROM NEW.incident_on THEN
      old_data := old_data || jsonb_build_object('incidentOn', OLD.incident_on);
      new_data := new_data || jsonb_build_object('incidentOn', NEW.incident_on);
    END IF;
    IF OLD.incident_place IS DISTINCT FROM NEW.incident_place THEN
      old_data := old_data || jsonb_build_object('incidentPlace', OLD.incident_place);
      new_data := new_data || jsonb_build_object('incidentPlace', NEW.incident_place);
    END IF;
    IF OLD.cause IS DISTINCT FROM NEW.cause THEN
      old_data := old_data || jsonb_build_object('cause', OLD.cause);
      new_data := new_data || jsonb_build_object('cause', NEW.cause);
    END IF;
    PERFORM public.audit_write(NEW.tenant_id, 'claim.details_changed', 'claim', NEW.id::text, NEW.id, old_data, new_data);
  END IF;
  IF OLD.stage IS DISTINCT FROM NEW.stage THEN
    PERFORM public.audit_write(
      NEW.tenant_id, 'claim.stage_changed', 'claim', NEW.id::text, NEW.id,
      jsonb_build_object('stage', OLD.stage),
      jsonb_build_object('stage', NEW.stage)
    );
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Replacing a function keeps its rights, so this changes nothing; it is said again so the rule stays in sight.
REVOKE EXECUTE ON FUNCTION public.audit_claim_update() FROM PUBLIC;
