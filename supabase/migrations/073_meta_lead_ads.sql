-- ============================================================
-- 073_meta_lead_ads.sql — in-CRM Meta Lead Ads connection (migration
-- test, T4D)
--
-- One Meta Lead Ads configuration per account and per Page, managed from
-- /lead-ads and used by POST/GET /api/meta/leadgen/webhook.
--
--   - Secrets (App Secret, Page Access Token, Webhook Verify Token) are
--     stored only as wacrm AES-GCM ciphertext (src/lib/whatsapp/
--     encryption.ts) in *_encrypted columns.
--   - Browser roles can never read those columns: authenticated gets a
--     column-level SELECT on non-secret metadata only; anon gets nothing.
--     The webhook and the Graph test/forms APIs read secrets with the
--     service role, scoped by account in the application.
--   - Members read the metadata; only admins (and owners) insert or
--     update (RLS + column grants). No client DELETE; account_id cannot
--     be changed by an update.
--   - UNIQUE (page_id): a Page delivers its leads to exactly one account.
--     UNIQUE (account_id): one connected Page per account for this test.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE TABLE IF NOT EXISTS meta_lead_ads_configs (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  app_id                      text NOT NULL,
  page_id                     text NOT NULL,
  page_name                   text,
  app_secret_encrypted        text NOT NULL,
  page_access_token_encrypted text NOT NULL,
  verify_token_encrypted      text NOT NULL,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT meta_lead_ads_configs_account_unique UNIQUE (account_id),
  CONSTRAINT meta_lead_ads_configs_page_unique UNIQUE (page_id),
  CONSTRAINT meta_lead_ads_configs_app_id_shape CHECK (app_id ~ '^[0-9]{1,32}$'),
  CONSTRAINT meta_lead_ads_configs_page_id_shape CHECK (page_id ~ '^[0-9]{1,32}$'),
  CONSTRAINT meta_lead_ads_configs_page_name_shape
    CHECK (page_name IS NULL OR char_length(page_name) <= 200)
);

ALTER TABLE meta_lead_ads_configs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS meta_lead_ads_configs_select ON meta_lead_ads_configs;
CREATE POLICY meta_lead_ads_configs_select ON meta_lead_ads_configs
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS meta_lead_ads_configs_insert ON meta_lead_ads_configs;
CREATE POLICY meta_lead_ads_configs_insert ON meta_lead_ads_configs
  FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS meta_lead_ads_configs_update ON meta_lead_ads_configs;
CREATE POLICY meta_lead_ads_configs_update ON meta_lead_ads_configs
  FOR UPDATE USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

REVOKE ALL ON TABLE meta_lead_ads_configs FROM anon, authenticated;
GRANT SELECT (id, account_id, app_id, page_id, page_name, created_at, updated_at)
  ON meta_lead_ads_configs TO authenticated;
GRANT INSERT (account_id, app_id, page_id, page_name, app_secret_encrypted,
              page_access_token_encrypted, verify_token_encrypted)
  ON meta_lead_ads_configs TO authenticated;
GRANT UPDATE (app_id, page_id, page_name, app_secret_encrypted,
              page_access_token_encrypted, verify_token_encrypted, updated_at)
  ON meta_lead_ads_configs TO authenticated;
GRANT ALL ON TABLE meta_lead_ads_configs TO service_role;

-- ============================================================
-- redeem_invitation: also refuse to delete an old account that holds a
-- Meta Lead Ads configuration. Body is 071's definition with
-- `meta_lead_ads_configs` added to the data check.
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
    UNION ALL SELECT 1 FROM meta_lead_ads_configs WHERE account_id = v_old_account_id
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
