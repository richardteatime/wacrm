-- What happens to a chat when its lead misses the call (migration 087), run
-- by `.github/workflows/migrations.yml` against the freshly migrated
-- database. In one transaction that is rolled back, so now() stands still.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@ci.test'),
  ('b0000000-0000-4000-8000-000000000002', 'owner-b@ci.test');

DO $$
DECLARE
  v_owner UUID := 'a0000000-0000-4000-8000-000000000001';
  v_a     UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = v_owner;
  PERFORM set_config('ci.account_a', v_a::text, true);
  PERFORM set_config('ci.account_b', account_id::text, true)
  FROM profiles WHERE user_id = 'b0000000-0000-4000-8000-000000000002';

  INSERT INTO ai_configs (account_id, provider, model, api_key, is_active, auto_reply_enabled,
                          auto_reply_mode, nudge_hours, followup_steps)
  VALUES (v_a, 'openai', 'm', 'k', true, true, 'qualify', '{3}',
          '[{"hours": 24, "template": "first", "language": "it", "variables": {}}]');
  INSERT INTO message_templates (user_id, account_id, name, language, body_text, category, status)
  VALUES (v_owner, v_a, 'first', 'it', 'Still there?', 'Marketing', 'APPROVED');

  -- Chose a time yesterday, said thanks to whoever has the chat now, and
  -- did not show up an hour ago.
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000001', v_owner, v_a, '15550000001');
  INSERT INTO conversations (id, user_id, account_id, contact_id, last_message_at,
                             assigned_agent_id, ai_autoreply_disabled, ai_reply_count,
                             ai_handoff_summary, status)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_owner, v_a,
          'c0000000-0000-4000-8000-000000000001', now() - interval '25 hours',
          v_owner, true, 7, 'Qualified lead', 'closed');
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'at six', now() - interval '27 hours'),
         ('d0000000-0000-4000-8000-000000000001', 'bot', 'booked!', now() - interval '26 hours'),
         ('d0000000-0000-4000-8000-000000000001', 'customer', 'thanks', now() - interval '25 hours');
  INSERT INTO ai_lead_states (conversation_id, account_id, outcome, handoff_reason, answered_inbound)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_a, 'qualified', 'x', 1);
  INSERT INTO appointments (id, account_id, contact_id, starts_at, booked_by, status)
  VALUES ('e0000000-0000-4000-8000-000000000001', v_a, 'c0000000-0000-4000-8000-000000000001',
          now() - interval '1 hour', 'agent', 'booked');
END;
$$;

CREATE FUNCTION pg_temp.mark(p_delay_ms integer DEFAULT 0, p_account text DEFAULT 'ci.account_a')
RETURNS uuid LANGUAGE sql AS $$
  SELECT mark_call_missed(current_setting(p_account)::uuid, 'e0000000-0000-4000-8000-000000000001', p_delay_ms);
$$;
-- The call and the chat after `p_change` and a click, taken back afterwards.
CREATE FUNCTION pg_temp.expect(p_case text, p_wanted text, p_change text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_found text;
BEGIN
  BEGIN
    EXECUTE p_change;
    PERFORM pg_temp.mark();
    RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = (
      SELECT a.status || CASE WHEN c.ai_autoreply_disabled THEN ', left alone' ELSE ', given back' END
             || CASE WHEN EXISTS (SELECT 1 FROM ai_turn_jobs) THEN ', written to' ELSE '' END
      FROM appointments a JOIN conversations c ON c.contact_id = a.contact_id);
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    v_found := SQLERRM;
  END;
  IF v_found IS DISTINCT FROM p_wanted THEN
    RAISE EXCEPTION '%: %', p_case, v_found;
  END IF;
END;
$$;

SELECT pg_temp.expect('they missed it', 'no_show, given back, written to', 'SELECT 1');
SELECT pg_temp.expect('it is still ahead', 'booked, left alone',
  $$UPDATE appointments SET starts_at = now() + interval '1 minute'$$);
SELECT pg_temp.expect('it was called off', 'cancelled, left alone',
  $$UPDATE appointments SET status = 'cancelled'$$);
SELECT pg_temp.expect('it was never confirmed', 'requested, left alone',
  $$UPDATE appointments SET status = 'requested'$$);
SELECT pg_temp.expect('the agent may not write', 'no_show, left alone', $$SELECT pg_temp.mark(NULL)$$);

DO $$
DECLARE
  v_a      UUID := current_setting('ci.account_a')::uuid;
  v_conv   UUID := 'd0000000-0000-4000-8000-000000000001';
  v_job    RECORD;
  v_text   TEXT;
BEGIN
  PERFORM pg_temp.mark(0, 'ci.account_b');
  IF EXISTS (SELECT 1 FROM appointments WHERE status = 'no_show') THEN
    RAISE EXCEPTION 'another account marked the call';
  END IF;

  -- Marked at night, to write in the morning.
  IF pg_temp.mark(3600000) IS DISTINCT FROM v_conv THEN
    RAISE EXCEPTION 'the agent did not get the chat';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM conversations
    WHERE id = v_conv AND status = 'open' AND assigned_agent_id IS NULL
      AND ai_reply_count = 0 AND ai_handoff_summary IS NULL
  ) THEN
    RAISE EXCEPTION 'the chat is not as a new one for the agent';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM ai_turn_jobs WHERE phase = 'decide' AND run_at = now() + interval '1 hour'
  ) OR EXISTS (SELECT 1 FROM claim_ai_turn_jobs(10)) THEN
    RAISE EXCEPTION 'the agent does not wait for the morning';
  END IF;
  IF pg_temp.mark(0) IS NOT NULL THEN
    RAISE EXCEPTION 'a second click gave the chat back again';
  END IF;
  IF EXISTS (SELECT 1 FROM claim_ai_turn_jobs(10)) THEN
    RAISE EXCEPTION 'a second click made the agent write at night';
  END IF;

  UPDATE ai_turn_jobs SET run_at = now();
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  v_text := commit_ai_lead_turn(v_job.job_id, 2,
    '{"outcome":"continue","messages":[{"text":"shall we try again?"}]}', NULL);
  IF v_text <> 'send' THEN
    RAISE EXCEPTION 'the agent could not write about the call: %', v_text;
  END IF;
  UPDATE ai_turn_jobs SET status = 'done';
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES (v_conv, 'bot', 'shall we try again?', now() - interval '30 minutes');
  IF NOT EXISTS (
    SELECT 1 FROM ai_lead_states WHERE outcome = 'continue' AND answered_inbound = 2
  ) THEN
    RAISE EXCEPTION 'the call is still to be written about';
  END IF;

  -- A day later. One message is enough, even though it is the first thing
  -- we wrote after their "thanks".
  UPDATE messages SET created_at = created_at - interval '26 hours';
  UPDATE appointments SET starts_at = starts_at - interval '26 hours';
  UPDATE conversations SET last_inbound_at = last_message_at - interval '26 hours',
                           last_message_at = now() - interval '26 hours 30 minutes';
  IF EXISTS (SELECT 1 FROM claim_ai_followup(v_a)) THEN
    RAISE EXCEPTION 'a lead who missed the call was written to again';
  END IF;
  UPDATE conversations SET last_inbound_at = now() - interval '23 hours';
  UPDATE appointments SET starts_at = now() - interval '22 hours';
  UPDATE messages SET created_at = now() - interval '21 hours' WHERE content_text = 'shall we try again?';
  IF enqueue_ai_nudges(v_a) <> 0 THEN
    RAISE EXCEPTION 'a lead who missed the call was pressed';
  END IF;
  -- They answered, and went quiet again: like anybody else.
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES (v_conv, 'customer', 'maybe', now() - interval '20 hours'),
         (v_conv, 'bot', 'when?', now() - interval '19 hours');
  UPDATE conversations SET last_inbound_at = now() - interval '20 hours',
                           last_message_at = now() - interval '19 hours';
  UPDATE ai_lead_states SET answered_inbound = 3;
  IF enqueue_ai_nudges(v_a) <> 1 THEN
    RAISE EXCEPTION 'a lead who answered is not followed any more';
  END IF;

  BEGIN
    UPDATE ai_configs SET missed_call_template = '["first"]';
    RAISE EXCEPTION 'a template of the wrong shape was stored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

-- Booked from the link by somebody who never wrote, or who has no chat.
DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::uuid;
BEGIN
  DELETE FROM ai_turn_jobs;
  DELETE FROM ai_lead_states;
  DELETE FROM messages;
  UPDATE appointments SET status = 'booked';
  PERFORM pg_temp.mark();
  IF commit_ai_lead_turn((SELECT job_id FROM claim_ai_turn_jobs(1)), 0,
                         '{"outcome":"continue","messages":[{"text":"hi"}]}', NULL) <> 'send' THEN
    RAISE EXCEPTION 'the agent has no turn with a lead who never wrote';
  END IF;
  DELETE FROM conversations;
  UPDATE appointments SET status = 'booked';
  IF pg_temp.mark() IS NOT NULL THEN
    RAISE EXCEPTION 'the agent got a chat that is not there';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM appointments WHERE status = 'no_show') THEN
    RAISE EXCEPTION 'a call without a chat was not marked';
  END IF;
END;
$$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM mark_call_missed(gen_random_uuid(), gen_random_uuid(), 0);
  RAISE EXCEPTION 'a client can make the agent write';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'missed call checks passed';
END;
$$;

ROLLBACK;
