-- ============================================================
-- 080 — APPOINTMENTS
-- ============================================================
-- Calls booked on the account's Cal.com page, by the lead agent or by the
-- contact. Free times are read from Cal.com when they are needed and never
-- stored; Cal.com stays the calendar, this table is what the CRM knows of it.

ALTER TABLE accounts
  -- The page people book on, such as https://cal.com/ada/intro.
  ADD COLUMN IF NOT EXISTS booking_url text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_booking_url_shape;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_booking_url_shape
  CHECK (char_length(booking_url) BETWEEN 1 AND 500);

-- Signs what Cal.com's webhook sends us. Encrypted like every secret, and
-- not a column of `accounts`, which the browser can read.
CREATE TABLE IF NOT EXISTS calendar_secrets (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  secret     text NOT NULL
);
ALTER TABLE calendar_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE calendar_secrets FROM anon, authenticated;
GRANT ALL ON TABLE calendar_secrets TO service_role;

CREATE TABLE IF NOT EXISTS appointments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id  uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  -- Cal.com's uid. NULL until it has answered.
  external_id text,
  starts_at   timestamptz NOT NULL,
  -- `requested` is written before asking Cal.com, so that a crash never
  -- books twice. A row left like this needs a person to confirm the call.
  status      text NOT NULL DEFAULT 'requested',
  booked_by   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointments_status_check CHECK (status IN ('requested', 'booked', 'cancelled')),
  CONSTRAINT appointments_booked_by_check CHECK (booked_by IN ('agent', 'contact')),
  CONSTRAINT appointments_external_id_key UNIQUE (account_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_appointments_contact
  ON appointments (contact_id, starts_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_contact_time
  ON appointments (contact_id, starts_at)
  WHERE status <> 'cancelled';

ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS appointments_select ON appointments;
CREATE POLICY appointments_select ON appointments FOR SELECT
  USING (is_account_member(account_id));

-- Written by the server only.
REVOKE ALL ON TABLE appointments FROM anon, authenticated;
GRANT SELECT ON TABLE appointments TO authenticated;
GRANT ALL ON TABLE appointments TO service_role;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_qualified', 'lead_needs_human',
                  'opted_out_wrote_again', 'daily_limit_reached',
                  'appointment_booked', 'appointment_cancelled'));
