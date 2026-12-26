-- Allow controlled backfill repair of lead routing only.
--
-- 071 made segment/tags immutable together with identity and attribution.
-- T4F needs to repair rows recorded as `unrouted` before the real form had
-- a route. PostgREST authenticated users already have no UPDATE grant;
-- only the trusted service role may change these two routing fields.
-- Identity, attribution, answers and timestamps remain immutable for all.

CREATE OR REPLACE FUNCTION public.prevent_lead_intake_identity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user <> 'service_role'
     AND (NEW.segment IS DISTINCT FROM OLD.segment
          OR NEW.tags IS DISTINCT FROM OLD.tags)
  THEN
    RAISE EXCEPTION 'lead intake % routing may be repaired only by service_role', OLD.id
      USING ERRCODE = '42501';
  END IF;

  IF NEW.account_id       IS DISTINCT FROM OLD.account_id
  OR NEW.external_id      IS DISTINCT FROM OLD.external_id
  OR NEW.external_id_kind IS DISTINCT FROM OLD.external_id_kind
  OR NEW.form_id          IS DISTINCT FROM OLD.form_id
  OR NEW.form_name        IS DISTINCT FROM OLD.form_name
  OR NEW.page_id          IS DISTINCT FROM OLD.page_id
  OR NEW.campaign_id      IS DISTINCT FROM OLD.campaign_id
  OR NEW.campaign_name    IS DISTINCT FROM OLD.campaign_name
  OR NEW.adset_id         IS DISTINCT FROM OLD.adset_id
  OR NEW.adset_name       IS DISTINCT FROM OLD.adset_name
  OR NEW.ad_id            IS DISTINCT FROM OLD.ad_id
  OR NEW.ad_name          IS DISTINCT FROM OLD.ad_name
  OR NEW.platform         IS DISTINCT FROM OLD.platform
  OR NEW.answers          IS DISTINCT FROM OLD.answers
  OR NEW.raw_payload      IS DISTINCT FROM OLD.raw_payload
  OR NEW.lead_created_at  IS DISTINCT FROM OLD.lead_created_at
  OR NEW.created_at       IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'lead intake % is immutable except contact_id and service-role route repair', OLD.id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.prevent_lead_intake_identity_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_lead_intake_identity_change() FROM PUBLIC, anon, authenticated;
