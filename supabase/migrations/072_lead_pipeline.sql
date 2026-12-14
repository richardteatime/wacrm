-- ============================================================
-- 072_lead_pipeline.sql — one automatic deal per lead intake
-- (migration test, T5 slice 1)
--
-- The lead intake paths (POST /api/leads/intake and the Meta leadgen
-- webhook) create a deal for each recorded phone lead when
-- LEAD_PIPELINE_ID / LEAD_PIPELINE_STAGE_NEW_ID are configured.
--
--   - `deals.lead_intake_id` links the automatic deal to its intake.
--     NULL for every existing and manually created deal: no backfill.
--   - Idempotency is enforced HERE: a partial UNIQUE index allows at
--     most one deal per intake, so concurrent retries converge on one
--     deal (the app re-reads the winner on a unique violation).
--   - The linked intake must belong to the deal's account (SECURITY
--     DEFINER check, like 068's pipeline check).
--   - API roles (authenticated / anon) cannot set or change the link;
--     only the service role writes it. Existing deal RLS policies and
--     grants are unchanged.
--   - ON DELETE SET NULL: removing an intake never removes its deal.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS lead_intake_id uuid
    REFERENCES lead_intakes(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS deals_lead_intake_unique
  ON deals (lead_intake_id)
  WHERE lead_intake_id IS NOT NULL;

-- A linked intake must belong to the deal's account.
CREATE OR REPLACE FUNCTION public.enforce_deal_lead_intake_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.lead_intake_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM lead_intakes li
    WHERE li.id = NEW.lead_intake_id AND li.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'deal lead intake % does not belong to account %',
      NEW.lead_intake_id, NEW.account_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_deal_lead_intake_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_deal_lead_intake_account() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS deals_enforce_lead_intake_account ON deals;
CREATE TRIGGER deals_enforce_lead_intake_account
  BEFORE INSERT OR UPDATE OF account_id, lead_intake_id ON deals
  FOR EACH ROW EXECUTE FUNCTION public.enforce_deal_lead_intake_account();

-- Only the service role links a deal to an intake. Invoker rights, so
-- `current_user` is the PostgREST role (same pattern as 047/055); the
-- FK's ON DELETE SET NULL runs as the table owner and is allowed.
CREATE OR REPLACE FUNCTION public.protect_deal_lead_intake_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.lead_intake_id IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.lead_intake_id IS DISTINCT FROM OLD.lead_intake_id)
  THEN
    RAISE EXCEPTION 'deals.lead_intake_id is managed by lead intake only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.protect_deal_lead_intake_link() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.protect_deal_lead_intake_link() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS deals_protect_lead_intake_link ON deals;
CREATE TRIGGER deals_protect_lead_intake_link
  BEFORE INSERT OR UPDATE OF lead_intake_id ON deals
  FOR EACH ROW EXECUTE FUNCTION public.protect_deal_lead_intake_link();
