-- Which quiet leads the agent writes to first, and which it does not
-- (migration 086), run by `.github/workflows/migrations.yml` against the
-- freshly migrated database. As in ai-followup-checks.sql: one lead who is
-- due, then one change at a time, in one transaction that is rolled back.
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
                          auto_reply_mode, nudge_hours)
  VALUES (v_a, 'openai', 'm', 'k', true, true, 'qualify', '{3,20}');

  -- Wrote four hours ago, got an answer a minute later, and then silence.
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000001', v_owner, v_a, '15550000001');
  INSERT INTO conversations (id, user_id, account_id, contact_id, last_message_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_owner, v_a,
          'c0000000-0000-4000-8000-000000000001', now() - interval '239 minutes');
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'hello', now() - interval '240 minutes'),
         ('d0000000-0000-4000-8000-000000000001', 'bot', 'hi, what do you need?', now() - interval '239 minutes');
  INSERT INTO ai_lead_states (conversation_id, account_id, answered_inbound)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_a, 1);

  INSERT INTO pipelines (id, user_id, account_id, name)
  VALUES ('e0000000-0000-4000-8000-000000000001', v_owner, v_a, 'Sales');
  INSERT INTO pipeline_stages (id, pipeline_id, name, position)
  VALUES ('e0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000001', 'New', 0);
  INSERT INTO flows (id, user_id, account_id, name, trigger_type)
  VALUES ('f0000000-0000-4000-8000-000000000001', v_owner, v_a, 'Menu', 'manual');
END;
$$;

-- Make a change, see whether the agent is asked to write, and take it back.
CREATE FUNCTION pg_temp.expect(p_case text, p_asked boolean, p_change text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_queued text;
BEGIN
  BEGIN
    EXECUTE p_change;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001',
      MESSAGE = enqueue_ai_nudges(current_setting('ci.account_a')::uuid);
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    v_queued := SQLERRM;
  END;
  IF v_queued <> p_asked::integer::text THEN
    RAISE EXCEPTION '%: asked % times', p_case, v_queued;
  END IF;
END;
$$;
CREATE FUNCTION pg_temp.silent_for(p_silence interval) RETURNS void LANGUAGE sql AS $$
  UPDATE messages SET created_at = now() - p_silence WHERE sender_type = 'bot';
  UPDATE messages SET created_at = now() - p_silence - interval '1 minute' WHERE sender_type = 'customer';
  UPDATE conversations SET last_message_at = now() - p_silence,
                           last_inbound_at = now() - p_silence - interval '1 minute';
$$;

SELECT pg_temp.expect('four hours of silence', true, 'SELECT 1');
SELECT pg_temp.expect('not yet three', false, $$SELECT pg_temp.silent_for('179 minutes')$$);
SELECT pg_temp.expect('nobody asked for it', false, $$UPDATE ai_configs SET nudge_hours = '{}'$$);
SELECT pg_temp.expect('found late, while WhatsApp still takes it', true,
  $$SELECT pg_temp.silent_for('23 hours')$$);
SELECT pg_temp.expect('WhatsApp is about to close', false,
  $$SELECT pg_temp.silent_for('23 hours 30 minutes')$$);

-- What stops it.
SELECT pg_temp.expect('they answered', false,
  $$INSERT INTO messages (conversation_id, sender_type, content_text)
    VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'here I am')$$);
SELECT pg_temp.expect('something they wrote was never answered', false,
  $$INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
    VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'and?', now() - interval '5 hours')$$);
SELECT pg_temp.expect('they are being answered', false,
  $$SELECT enqueue_ai_turn(current_setting('ci.account_a')::uuid, 'd0000000-0000-4000-8000-000000000001', 0)$$);
SELECT pg_temp.expect('the answer never arrived', false,
  $$UPDATE messages SET status = 'failed' WHERE sender_type = 'bot'$$);
SELECT pg_temp.expect('they heard from us an hour ago', false,
  $$UPDATE conversations SET last_message_at = now() - interval '1 hour'$$);
SELECT pg_temp.expect('they wrote STOP', false,
  $$UPDATE contacts SET opted_out_at = now(), opted_out_via = 'message'$$);
SELECT pg_temp.expect('they booked a call', false,
  $$INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() + interval '1 day', 'contact', 'booked' FROM contacts$$);
SELECT pg_temp.expect('they cancelled the call', true,
  $$INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() + interval '1 day', 'contact', 'cancelled' FROM contacts$$);
SELECT pg_temp.expect('the agent is done with them', false,
  $$UPDATE ai_lead_states SET outcome = 'needs_human'$$);
SELECT pg_temp.expect('a person has the chat', false,
  $$UPDATE conversations SET assigned_agent_id = 'a0000000-0000-4000-8000-000000000001'$$);
SELECT pg_temp.expect('the agent is paused there', false,
  $$UPDATE conversations SET ai_autoreply_disabled = true$$);
CREATE FUNCTION pg_temp.a_person_sent(p_type text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO messages (conversation_id, sender_type, sender_id, content_type, content_text, created_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', 'agent', 'a0000000-0000-4000-8000-000000000001',
          p_type, 'talk to you on Thursday', now() - interval '200 minutes');
$$;
SELECT pg_temp.expect('a person wrote to them', false, $$SELECT pg_temp.a_person_sent('text')$$);
SELECT pg_temp.expect('a person only sent them a template', true, $$SELECT pg_temp.a_person_sent('template')$$);
SELECT pg_temp.expect('the chat is closed', false, $$UPDATE conversations SET status = 'closed'$$);
SELECT pg_temp.expect('the deal was closed meanwhile', false,
  $$INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, status)
    SELECT user_id, account_id, 'e0000000-0000-4000-8000-000000000001',
           'e0000000-0000-4000-8000-000000000002', id, 'Site', 'lost' FROM contacts$$);
SELECT pg_temp.expect('a flow is talking to them', false,
  $$INSERT INTO flow_runs (flow_id, user_id, account_id, contact_id, status)
    SELECT 'f0000000-0000-4000-8000-000000000001', user_id, account_id, id, 'active' FROM contacts$$);
SELECT pg_temp.expect('the agent only answers questions', false,
  $$UPDATE ai_configs SET auto_reply_mode = 'answer'$$);
SELECT pg_temp.expect('automatic replies are off', false,
  $$UPDATE ai_configs SET auto_reply_enabled = false$$);
SELECT pg_temp.expect('the assistant is off', false, $$UPDATE ai_configs SET is_active = false$$);

-- As many times as there are hours, for each silence.
CREATE FUNCTION pg_temp.already(p_times integer) RETURNS void LANGUAGE sql AS $$
  UPDATE ai_lead_states SET nudges = p_times, nudged_inbound = 1;
$$;
SELECT pg_temp.expect('the second waits for its time', false, $$SELECT pg_temp.already(1)$$);
SELECT pg_temp.expect('the second, after twenty hours', true,
  $$SELECT pg_temp.already(1), pg_temp.silent_for('20 hours')$$);
SELECT pg_temp.expect('the first is still being written', false,
  $$UPDATE ai_configs SET nudge_hours = '{2,3}';
    SELECT enqueue_ai_nudges(current_setting('ci.account_a')::uuid);
    UPDATE ai_turn_jobs SET status = 'running', locked_at = now()$$);
SELECT pg_temp.expect('no third', false,
  $$SELECT pg_temp.already(2), pg_temp.silent_for('20 hours')$$);
SELECT pg_temp.expect('silent again after an answer', true,
  $$SELECT pg_temp.already(2);
    INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
    VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'maybe', now() - interval '240 minutes');
    UPDATE ai_lead_states SET answered_inbound = 2$$);

-- Twelve leads go quiet together, and are asked about ten at a time.
DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::uuid;
BEGIN
  INSERT INTO contacts (user_id, account_id, phone)
  SELECT user_id, account_id, (15550000100 + n)::text FROM contacts, generate_series(1, 11) n;
  INSERT INTO conversations (user_id, account_id, contact_id, last_message_at)
  SELECT ct.user_id, ct.account_id, ct.id, c.last_message_at
  FROM contacts ct, conversations c WHERE ct.id <> c.contact_id;
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  SELECT c.id, m.sender_type, m.content_text, m.created_at
  FROM conversations c, messages m WHERE c.id <> m.conversation_id;
  INSERT INTO ai_lead_states (conversation_id, account_id, answered_inbound)
  SELECT c.id, c.account_id, 1 FROM conversations c, ai_lead_states s WHERE c.id <> s.conversation_id;
  IF enqueue_ai_nudges(v_a) <> 10 OR enqueue_ai_nudges(v_a) <> 0 THEN
    RAISE EXCEPTION 'too many leads were asked about at once';
  END IF;
  -- One of the other two writes: the answer does not wait for all of these.
  UPDATE ai_turn_jobs SET run_at = now() - interval '1 minute';
  PERFORM enqueue_ai_turn(v_a, c.id, 0) FROM conversations c
  WHERE NOT EXISTS (SELECT 1 FROM ai_turn_jobs j WHERE j.conversation_id = c.id) LIMIT 1;
  IF (SELECT phase FROM claim_ai_turn_jobs(1)) <> 'decide' THEN
    RAISE EXCEPTION 'an answer waited behind leads who are not waiting';
  END IF;
  UPDATE ai_turn_jobs SET status = 'done';
  IF enqueue_ai_nudges(v_a) <> 2 THEN
    RAISE EXCEPTION 'the others were not next';
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = 'take it all back';
EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
END;
$$;

DO $$
DECLARE
  v_a     UUID := current_setting('ci.account_a')::uuid;
  v_conv  UUID := 'd0000000-0000-4000-8000-000000000001';
  v_job   RECORD;
  v_wrong TEXT;
BEGIN
  IF enqueue_ai_nudges(current_setting('ci.account_b')::uuid) <> 0 THEN
    RAISE EXCEPTION 'the agent of another account was asked to write';
  END IF;
  IF enqueue_ai_nudges(v_a) <> 1 OR enqueue_ai_nudges(v_a) <> 0 THEN
    RAISE EXCEPTION 'the agent was not asked exactly once';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ai_lead_states WHERE nudges = 1 AND nudged_inbound = 1) THEN
    RAISE EXCEPTION 'the first time was not counted';
  END IF;
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  IF v_job.conversation_id IS DISTINCT FROM v_conv OR v_job.phase <> 'nudge' OR v_job.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'the wrong turn was queued: %', v_job;
  END IF;
  -- It found nothing to say: not asked again until the second time.
  UPDATE ai_turn_jobs SET status = 'done';
  IF enqueue_ai_nudges(v_a) <> 0 THEN
    RAISE EXCEPTION 'the agent was asked again right away';
  END IF;

  -- They write while it waits in the queue: now it is an answer.
  UPDATE ai_lead_states SET nudges = 0;
  PERFORM enqueue_ai_nudges(v_a);
  INSERT INTO messages (conversation_id, sender_type, content_text) VALUES (v_conv, 'customer', 'here I am');
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  IF (SELECT string_agg(phase, ' ') FROM ai_turn_jobs WHERE status = 'queued') <> 'decide' THEN
    RAISE EXCEPTION 'a message did not take the place of what the agent was about to write';
  END IF;

  FOREACH v_wrong IN ARRAY ARRAY['{1,2,3,4}', '{3,NULL}'] LOOP
    BEGIN
      EXECUTE format('UPDATE ai_configs SET nudge_hours = %L', v_wrong);
      RAISE EXCEPTION 'hours of the wrong shape were stored: %', v_wrong;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
END;
$$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM enqueue_ai_nudges(gen_random_uuid());
  RAISE EXCEPTION 'a client can make the agent write';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'nudge checks passed';
END;
$$;

ROLLBACK;
