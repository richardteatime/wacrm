-- ============================================================
-- 079 — OPT-OUT AND SENDING RULES
-- ============================================================
-- One STOP for everything. A contact who asks not to be written to is
-- marked on the contact, whoever noticed it, and every send path checks
-- the mark (src/lib/whatsapp/opt-out.ts).
--
-- `opted_out_at` is the time of the message that asked, so whatever the
-- customer writes later compares as newer than the request. How we know:
--   message    they wrote STOP or the like
--   ai         the lead agent understood it from what they wrote
--   team       a colleague marked it by hand
--   whatsapp   they refused marketing in WhatsApp itself: only marketing
--              templates stop, which Meta would not deliver anyway
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS opted_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS opted_out_via text;
ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_opted_out_shape;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_opted_out_shape CHECK (
    (opted_out_at IS NULL) = (opted_out_via IS NULL)
    AND opted_out_via IN ('message', 'whatsapp', 'ai', 'team')
  );
CREATE INDEX IF NOT EXISTS idx_contacts_account_opted_out
  ON contacts (account_id)
  WHERE opted_out_at IS NOT NULL;

-- The lead agent's `opted_out` is a STOP too, in the same transaction as
-- the decision that recognised it.
CREATE OR REPLACE FUNCTION public.record_ai_opt_out()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE contacts ct
  SET opted_out_at = COALESCE(c.last_inbound_at, now()),
      opted_out_via = 'ai'
  FROM conversations c
  WHERE c.id = NEW.conversation_id
    AND ct.id = c.contact_id
    AND (ct.opted_out_at IS NULL OR ct.opted_out_via = 'whatsapp');
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.record_ai_opt_out() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_ai_opt_out() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ai_lead_states_record_opt_out ON ai_lead_states;
CREATE TRIGGER ai_lead_states_record_opt_out
  AFTER INSERT OR UPDATE OF outcome ON ai_lead_states
  FOR EACH ROW WHEN (NEW.outcome = 'opted_out')
  EXECUTE FUNCTION public.record_ai_opt_out();

-- ------------------------------------------------------------
-- What automatic messages have to respect, per account
-- ------------------------------------------------------------
-- The hours hold back what nobody is waiting for: follow-ups, and
-- automations resumed after a long wait. Replies and the first contact
-- with someone who has just written go out at any time. Equal times mean
-- all day; a window may cross midnight.
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS time_zone text NOT NULL DEFAULT 'Europe/Rome',
  ADD COLUMN IF NOT EXISTS send_from time NOT NULL DEFAULT '08:30',
  ADD COLUMN IF NOT EXISTS send_to time NOT NULL DEFAULT '21:00',
  -- Templates automations and the agent may send in a day. NULL: no limit.
  ADD COLUMN IF NOT EXISTS daily_template_cap integer,
  -- The last day admins were told the limit was reached.
  ADD COLUMN IF NOT EXISTS cap_alerted_on date,
  -- One goodbye to whoever writes STOP. NULL: say nothing.
  ADD COLUMN IF NOT EXISTS opt_out_reply text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_sending_rules_shape;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_sending_rules_shape CHECK (
    char_length(time_zone) BETWEEN 1 AND 64
    AND (daily_template_cap IS NULL OR daily_template_cap BETWEEN 1 AND 100000)
    AND (opt_out_reply IS NULL
         OR (btrim(opt_out_reply) <> '' AND char_length(opt_out_reply) <= 1000))
  );

-- An automation held back by the hours or the limit goes on AT the step it
-- was parked at, instead of after it.
ALTER TABLE automation_pending_executions
  ADD COLUMN IF NOT EXISTS repeat_step boolean NOT NULL DEFAULT false;

-- Today's automatic templates, counted before each one.
CREATE INDEX IF NOT EXISTS idx_messages_bot_templates
  ON messages (created_at)
  WHERE sender_type = 'bot' AND content_type = 'template';

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_qualified', 'lead_needs_human',
                  'opted_out_wrote_again', 'daily_limit_reached'));
