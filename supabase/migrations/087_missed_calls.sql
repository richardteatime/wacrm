-- ============================================================
-- 087 — A LEAD WHO DID NOT SHOW UP FOR THE CALL
-- ============================================================
-- Somebody says so, in the CRM or in Cal.com. The lead agent takes the chat
-- back and writes first, to find another time: in its own words while
-- WhatsApp still takes them, with a template afterwards.
--
-- Like any call that was not cancelled, a missed one keeps the messages of
-- migrations 081 and 086 away until the lead writes again.

ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_status_check;
ALTER TABLE appointments
  ADD CONSTRAINT appointments_status_check
  CHECK (status IN ('requested', 'booked', 'cancelled', 'no_show'));

ALTER TABLE ai_configs
  -- { "template": "...", "language": "it", "variables": {} }, or NULL to
  -- write only while no template is needed.
  ADD COLUMN IF NOT EXISTS missed_call_template jsonb;
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_missed_call_template_shape;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_missed_call_template_shape
  CHECK (jsonb_typeof(missed_call_template) = 'object');

-- `missed_call` until the agent has written about it: see below.
ALTER TABLE ai_lead_states DROP CONSTRAINT IF EXISTS ai_lead_states_outcome_check;
ALTER TABLE ai_lead_states
  ADD CONSTRAINT ai_lead_states_outcome_check
  CHECK (outcome IN ('continue', 'qualified', 'not_qualified', 'needs_human', 'opted_out', 'missed_call'));

-- Mark a call that was missed and, with a delay, let the agent write about
-- it. Returns the conversation it takes back: NULL when there is none, or
-- when the call was not there to be missed. So a second click does nothing.
CREATE OR REPLACE FUNCTION public.mark_call_missed(
  p_account_id     uuid,
  p_appointment_id uuid,
  -- How long until the agent may write, NULL when it may not at all.
  p_delay_ms       integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact      uuid;
  v_conversation uuid;
BEGIN
  UPDATE appointments
  SET status = 'no_show', updated_at = now()
  WHERE id = p_appointment_id AND account_id = p_account_id
    AND status = 'booked' AND starts_at <= now()
  RETURNING contact_id INTO v_contact;
  IF v_contact IS NULL OR p_delay_ms IS NULL THEN
    RETURN NULL;
  END IF;

  -- As when a person gives the chat back in the inbox.
  UPDATE conversations
  SET ai_autoreply_disabled = false, assigned_agent_id = NULL, ai_reply_count = 0,
      ai_handoff_summary = NULL, status = 'open', updated_at = now()
  WHERE account_id = p_account_id AND contact_id = v_contact
  RETURNING id INTO v_conversation;
  IF v_conversation IS NULL THEN
    RETURN NULL;
  END IF;

  -- The last thing they wrote counts as unanswered, even if it was never
  -- there: that is what gives the agent a turn.
  INSERT INTO ai_lead_states (conversation_id, account_id, outcome, answered_inbound)
  SELECT v_conversation, p_account_id, 'missed_call', count(*) - 1
  FROM messages
  WHERE conversation_id = v_conversation AND sender_type = 'customer'
  ON CONFLICT (conversation_id) DO UPDATE
    SET outcome = EXCLUDED.outcome,
        answered_inbound = EXCLUDED.answered_inbound,
        handoff_reason = NULL,
        updated_at = now();
  PERFORM enqueue_ai_turn(p_account_id, v_conversation, p_delay_ms);
  RETURN v_conversation;
END;
$$;

ALTER FUNCTION public.mark_call_missed(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_call_missed(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_call_missed(uuid, uuid, integer) TO service_role;
