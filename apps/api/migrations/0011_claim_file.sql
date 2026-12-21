ALTER TABLE "claims" ADD COLUMN "incident_on" date;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "incident_place" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "cause" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "details_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "assign_by" date;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "decide_by" date;--> statement-breakpoint
ALTER TABLE "policies" ADD COLUMN "cover_limit_cents" integer;--> statement-breakpoint
ALTER TABLE "policies" ADD COLUMN "deductible_cents" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "assign_within_days" integer;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "decide_within_days" integer;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_incident_on" CHECK ("claims"."incident_on" <= "claims"."reported_on");--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_incident_place" CHECK (char_length("claims"."incident_place") BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_cause" CHECK ("claims"."cause" IN ('storm', 'flood', 'water_leak', 'fire', 'theft', 'collision', 'accidental_damage', 'illness_or_injury', 'travel_disruption', 'lost_luggage', 'other'));--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_details_version" CHECK ("claims"."details_version" >= 1);--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_cover" CHECK (("policies"."cover_limit_cents" IS NULL AND "policies"."deductible_cents" IS NULL) OR ("policies"."cover_limit_cents" IS NOT NULL AND "policies"."deductible_cents" IS NOT NULL AND "policies"."cover_limit_cents" > 0 AND "policies"."deductible_cents" >= 0 AND "policies"."deductible_cents" < "policies"."cover_limit_cents"));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_assign_within_days" CHECK ("tenants"."assign_within_days" BETWEEN 1 AND 365);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_decide_within_days" CHECK ("tenants"."decide_within_days" BETWEEN 1 AND 365);--> statement-breakpoint
-- Hand-written from here on: Drizzle does not model triggers or functions. The ALTER TABLE "claims" above holds the
-- table's lock until this migration commits, so no write of the old API falls between the old and new functions.
-- Made-up cover for the policies that are already there, the same as the seed's COVER in src/made-up-data.ts.
UPDATE "policies" SET
  "cover_limit_cents" = CASE "product" WHEN 'home' THEN 25000000 WHEN 'auto' THEN 5000000 WHEN 'travel' THEN 1000000 WHEN 'pet' THEN 750000 END,
  "deductible_cents" = CASE "product" WHEN 'home' THEN 100000 WHEN 'auto' THEN 50000 WHEN 'travel' THEN 10000 WHEN 'pet' THEN 25000 END
WHERE "cover_limit_cents" IS NULL;--> statement-breakpoint
-- The deadlines of the claims that are already there, from the defaults. The audit trigger of 0010 runs and writes
-- nothing: neither a decision nor an owner changes.
UPDATE "claims" SET "assign_by" = "reported_on" + 1, "decide_by" = "reported_on" + 30 WHERE "assign_by" IS NULL;--> statement-breakpoint
-- The deadlines of every new claim, whatever the insert sends: the report day plus the organisation's days, or 1 and
-- 30 when it has none. It only reads the organisation, which every user may read.
CREATE FUNCTION public.claim_deadlines()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  assign_days integer;
  decide_days integer;
BEGIN
  SELECT tenants.assign_within_days, tenants.decide_within_days INTO assign_days, decide_days FROM public.tenants WHERE tenants.id = NEW.tenant_id;
  NEW.assign_by := NEW.reported_on + coalesce(assign_days, 1);
  NEW.decide_by := NEW.reported_on + coalesce(decide_days, 30);
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- The version of the incident facts: one up when any of them changes, else as it was, whatever the update sends.
CREATE FUNCTION public.claim_details_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (OLD.incident_on, OLD.incident_place, OLD.cause) IS DISTINCT FROM (NEW.incident_on, NEW.incident_place, NEW.cause) THEN
    NEW.details_version := OLD.details_version + 1;
  ELSE
    NEW.details_version := OLD.details_version;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.claim_deadlines() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.claim_details_version() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "claims_deadlines" BEFORE INSERT ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_deadlines();--> statement-breakpoint
CREATE TRIGGER "claims_details_version" BEFORE UPDATE ON "claims" FOR EACH ROW EXECUTE FUNCTION public.claim_details_version();--> statement-breakpoint
-- A filed claim, with the values it was filed with, the incident facts included.
CREATE OR REPLACE FUNCTION public.audit_claim_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.audit_write(
    NEW.tenant_id, 'claim.filed', 'claim', NEW.id::text, NEW.id, NULL,
    jsonb_build_object('policyId', NEW.policy_id, 'status', NEW.status, 'description', NEW.description, 'amountCents', NEW.amount_cents, 'reportedOn', NEW.reported_on, 'channel', NEW.channel, 'filedById', NEW.filed_by, 'incidentOn', NEW.incident_on, 'incidentPlace', NEW.incident_place, 'cause', NEW.cause)
  );
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- A decision, a change of owner and a change of the incident facts, each with its old and new values. The facts keep
-- only the keys that changed. One update that changes more than one of them writes one row for each.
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
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Replacing a function keeps its rights, so this changes nothing; it is said again so the rule stays in sight.
REVOKE EXECUTE ON FUNCTION public.audit_claim_insert() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.audit_claim_update() FROM PUBLIC;
