-- ============================================================
-- 077 — WEB PUSH SUBSCRIPTIONS (T5F2, S20)
-- ============================================================
-- One row per browser/device push subscription (PWA on a phone,
-- desktop browser). Rows are written ONLY by the server API
-- (/api/push/subscribe, service role) which derives account_id and
-- user_id from the caller's session — never from the request body.
-- The server push sender (service role) reads rows scoped by
-- account_id + user_id and deletes subscriptions the push service
-- reports as gone (404/410).
--
-- Clients may only SELECT (without the encryption keys) and DELETE
-- their own rows. No client INSERT/UPDATE. anon gets nothing.
--
-- `endpoint` is UNIQUE: a browser has exactly one subscription per
-- origin, so the same endpoint is never stored twice; the API refuses
-- to move an endpoint from one user to another.

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE
    CHECK (char_length(endpoint) <= 2048 AND endpoint LIKE 'https://%'),
  p256dh TEXT NOT NULL CHECK (char_length(p256dh) BETWEEN 1 AND 256),
  auth TEXT NOT NULL CHECK (char_length(auth) BETWEEN 1 AND 256),
  user_agent TEXT CHECK (user_agent IS NULL OR char_length(user_agent) <= 512),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_success_at TIMESTAMPTZ
);

-- Sender lookup: account + recipients.
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_account_user
  ON push_subscriptions(account_id, user_id);
-- auth.users ON DELETE CASCADE + own-row RLS.
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions(user_id);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_subscriptions_select_own ON push_subscriptions;
CREATE POLICY push_subscriptions_select_own ON push_subscriptions FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS push_subscriptions_delete_own ON push_subscriptions;
CREATE POLICY push_subscriptions_delete_own ON push_subscriptions FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- 064 default privileges grant authenticated full DML on new tables;
-- strip them and re-grant the minimum. The p256dh/auth key material is
-- not client-readable even for the owner.
REVOKE ALL ON TABLE push_subscriptions FROM anon, authenticated;
GRANT SELECT (id, account_id, user_id, endpoint, user_agent, created_at, last_success_at)
  ON push_subscriptions TO authenticated;
GRANT DELETE ON push_subscriptions TO authenticated;
GRANT ALL ON TABLE push_subscriptions TO service_role;
