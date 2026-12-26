-- ============================================================
-- 076 — LEAD RECEIVED NOTIFICATIONS (T5F1, S20)
-- ============================================================
-- In-app alert for every account owner/admin when a new lead intake is
-- recorded. Rows are written by the server (service role) from the lead
-- ingest path, exactly once per (recipient, intake).
--
--   - `type` additionally allows 'lead_received'; 'conversation_assigned'
--     and its trigger (027/055) are unchanged.
--   - `lead_intake_id` (nullable) links the alert to its intake and is
--     removed with it. Existing rows keep NULL.
--   - UNIQUE (user_id, lead_intake_id) makes a retried insert a no-op
--     (ON CONFLICT DO NOTHING). NULLs are distinct, so the many
--     conversation_assigned rows (lead_intake_id NULL) never collide.
--
-- RLS policies and grants are unchanged: recipients still only SELECT
-- their own rows and UPDATE read_at; there is still no client INSERT.
-- Web Push subscriptions are a separate migration (077).

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS lead_intake_id UUID REFERENCES lead_intakes(id) ON DELETE CASCADE;

-- Replace the 027 inline CHECK (auto-named notifications_type_check).
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received'));

-- A lead alert always names its intake, so the idempotency key applies.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_lead_received_intake_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_lead_received_intake_check
  CHECK (type <> 'lead_received' OR lead_intake_id IS NOT NULL);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notifications_user_lead_intake_key'
      AND conrelid = 'public.notifications'::regclass
  ) THEN
    ALTER TABLE notifications
      ADD CONSTRAINT notifications_user_lead_intake_key UNIQUE (user_id, lead_intake_id);
  END IF;
END $$;

-- Supports the ON DELETE CASCADE from lead_intakes.
CREATE INDEX IF NOT EXISTS idx_notifications_lead_intake
  ON notifications(lead_intake_id)
  WHERE lead_intake_id IS NOT NULL;
