-- ============================================================
-- 071_lead_intakes.sql — Meta lead form intake records (migration test, T4)
--
-- One row per received Meta lead, written by POST /api/leads/intake
-- through the service-role client.
--
--   - Idempotency is enforced HERE, not only by the app's
--     check-then-insert: UNIQUE (account_id, external_id). The
--     external id is the immutable Meta lead id, or a deterministic
--     `content:<sha256>` fallback when the source sends no id.
--   - The person is the wacrm contact (unique per account + phone,
--     see 022). Several distinct leads for one phone are several rows
--     linked to the same contact. Email-only leads have no contact.
--   - Identity, attribution and raw payload are immutable once
--     recorded; only `contact_id` may change (re-link / SET NULL).
--   - Members may read; only the service role writes.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS lead_intakes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id       uuid REFERENCES contacts(id) ON DELETE SET NULL,
  external_id      text NOT NULL,
  external_id_kind text NOT NULL,
  form_id          text,
  form_name        text,
  page_id          text,
  campaign_id      text,
  campaign_name    text,
  adset_id         text,
  adset_name       text,
  ad_id            text,
  ad_name          text,
  platform         text,
  segment          text NOT NULL,
  tags             text[] NOT NULL DEFAULT '{}',
  name             text,
  phone            text,
  email            text,
  answers          jsonb NOT NULL DEFAULT '{}'::jsonb,
  raw_payload      jsonb NOT NULL,
  lead_created_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT lead_intakes_account_external_unique UNIQUE (account_id, external_id),
  CONSTRAINT lead_intakes_external_id_shape
    CHECK (char_length(external_id) BETWEEN 1 AND 200),
  CONSTRAINT lead_intakes_external_id_kind
    CHECK (external_id_kind IN ('meta_lead_id', 'content_hash')),
  CONSTRAINT lead_intakes_segment_shape
    CHECK (segment ~ '^[a-z0-9_-]{1,64}$'),
  CONSTRAINT lead_intakes_person_present
    CHECK (phone IS NOT NULL OR email IS NOT NULL),
  CONSTRAINT lead_intakes_answers_shape
    CHECK (jsonb_typeof(answers) = 'object'),
  CONSTRAINT lead_intakes_raw_payload_shape
    CHECK (
      jsonb_typeof(raw_payload) = 'object'
      AND octet_length(raw_payload::text) <= 131072
    )
);

CREATE INDEX IF NOT EXISTS idx_lead_intakes_account_created
  ON lead_intakes (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_intakes_contact
  ON lead_intakes (contact_id)
  WHERE contact_id IS NOT NULL;

-- A linked contact must belong to the intake's account.
CREATE OR REPLACE FUNCTION public.enforce_lead_intake_contact_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM contacts c
    WHERE c.id = NEW.contact_id AND c.account_id = NEW.account_id
  ) THEN
    RAISE EXCEPTION 'lead intake contact % does not belong to account %',
      NEW.contact_id, NEW.account_id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_lead_intake_contact_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_lead_intake_contact_account() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS lead_intakes_enforce_contact_account ON lead_intakes;
CREATE TRIGGER lead_intakes_enforce_contact_account
  BEFORE INSERT OR UPDATE OF account_id, contact_id ON lead_intakes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_lead_intake_contact_account();

-- Recorded lead identity, attribution and payload never change.
CREATE OR REPLACE FUNCTION public.prevent_lead_intake_identity_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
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
  OR NEW.segment          IS DISTINCT FROM OLD.segment
  OR NEW.tags             IS DISTINCT FROM OLD.tags
  OR NEW.answers          IS DISTINCT FROM OLD.answers
  OR NEW.raw_payload      IS DISTINCT FROM OLD.raw_payload
  OR NEW.lead_created_at  IS DISTINCT FROM OLD.lead_created_at
  OR NEW.created_at       IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'lead intake % is immutable except contact_id', OLD.id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.prevent_lead_intake_identity_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_lead_intake_identity_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS lead_intakes_immutable_identity ON lead_intakes;
CREATE TRIGGER lead_intakes_immutable_identity
  BEFORE UPDATE ON lead_intakes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_lead_intake_identity_change();

-- RLS: account members read; writes are service-role only.
ALTER TABLE lead_intakes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS lead_intakes_select ON lead_intakes;
CREATE POLICY lead_intakes_select ON lead_intakes FOR SELECT
  USING (is_account_member(account_id));

REVOKE ALL ON TABLE lead_intakes FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE lead_intakes FROM authenticated;
GRANT SELECT ON TABLE lead_intakes TO authenticated;
GRANT ALL ON TABLE lead_intakes TO service_role;

-- ============================================================
-- redeem_invitation: also refuse to delete an old account that holds
-- lead intakes (they would cascade away with the account). Body is
-- 047's definition with `lead_intakes` added to the data check.
-- ============================================================

CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM lead_intakes WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
