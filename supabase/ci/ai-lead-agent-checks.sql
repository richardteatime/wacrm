-- Behaviour of the lead agent (migrations 078, 079, 083 and 084), run by
-- `.github/workflows/migrations.yml` against the freshly migrated
-- database. Everything happens in one transaction and is rolled back, so
-- now() stands still: due times are moved by hand.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@ci.test'),
  ('b0000000-0000-4000-8000-000000000002', 'owner-b@ci.test');

DO $$
DECLARE
  v_a UUID;
  v_b UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'a0000000-0000-4000-8000-000000000001';
  SELECT account_id INTO v_b FROM profiles WHERE user_id = 'b0000000-0000-4000-8000-000000000002';
  PERFORM set_config('ci.account_a', v_a::text, true);
  PERFORM set_config('ci.account_b', v_b::text, true);

  INSERT INTO contacts (id, user_id, account_id, phone)
  SELECT ('c0000000-0000-4000-8000-00000000000' || n)::uuid,
         'a0000000-0000-4000-8000-000000000001', v_a, '1555000000' || n
  FROM generate_series(1, 5) n;
  INSERT INTO conversations (id, user_id, account_id, contact_id)
  SELECT ('d0000000-0000-4000-8000-00000000000' || n)::uuid,
         'a0000000-0000-4000-8000-000000000001', v_a,
         ('c0000000-0000-4000-8000-00000000000' || n)::uuid
  FROM generate_series(1, 5) n;
  INSERT INTO messages (conversation_id, sender_type, content_text)
  SELECT ('d0000000-0000-4000-8000-00000000000' || n)::uuid, 'customer', 'hello'
  FROM generate_series(1, 5) n;
END;
$$;

-- Voice notes sent together are read in the order they came in, also when the
-- last one is the first to be transcribed.
DO $$
DECLARE
  v_conv UUID := 'd0000000-0000-4000-8000-000000000006';
  v_said TEXT;
BEGIN
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000006', 'a0000000-0000-4000-8000-000000000001',
          current_setting('ci.account_a')::uuid, '15550000006');
  INSERT INTO conversations (id, user_id, account_id, contact_id)
  VALUES (v_conv, 'a0000000-0000-4000-8000-000000000001', current_setting('ci.account_a')::uuid,
          'c0000000-0000-4000-8000-000000000006');
  FOR n IN 1..3 LOOP
    INSERT INTO messages (conversation_id, sender_type, content_type, message_id, created_at)
    VALUES (v_conv, 'customer', 'audio', 'together-' || n, '2026-01-05 10:00:05+00');
  END LOOP;
  INSERT INTO messages (conversation_id, sender_type, content_type, message_id, created_at)
  VALUES (v_conv, 'customer', 'audio', 'together-4', '2026-01-05 10:00:06+00');
  FOR n IN REVERSE 4..1 LOOP
    UPDATE messages SET content_text = n::text
    WHERE conversation_id = v_conv AND message_id = 'together-' || n;
  END LOOP;

  SELECT string_agg(content_text, ' ' ORDER BY created_at) INTO v_said
  FROM messages WHERE conversation_id = v_conv;
  IF v_said <> '1 2 3 4' THEN
    RAISE EXCEPTION 'voice notes sent together are out of order: %', v_said;
  END IF;
  IF (SELECT count(DISTINCT created_at) FROM messages WHERE conversation_id = v_conv) <> 4 THEN
    RAISE EXCEPTION 'two messages have the same time';
  END IF;
  IF (SELECT max(created_at) FROM messages WHERE conversation_id = v_conv) <> '2026-01-05 10:00:06+00' THEN
    RAISE EXCEPTION 'a message of the next second was moved';
  END IF;
END;
$$;

-- Debounce, claim, supersede.
DO $$
DECLARE
  v_a       UUID := current_setting('ci.account_a')::uuid;
  v_b       UUID := current_setting('ci.account_b')::uuid;
  v_conv    UUID := 'd0000000-0000-4000-8000-000000000001';
  v_first   UUID;
  v_second  UUID;
  v_job     RECORD;
  v_count   INTEGER;
  v_text    TEXT;
BEGIN
  IF enqueue_ai_turn(v_b, v_conv, 0) IS NOT NULL THEN
    RAISE EXCEPTION 'a turn was queued for another account''s conversation';
  END IF;

  v_first := enqueue_ai_turn(v_a, v_conv, 5000);
  IF enqueue_ai_turn(v_a, v_conv, 5000) IS DISTINCT FROM v_first THEN
    RAISE EXCEPTION 'two messages close together queued two turns';
  END IF;
  SELECT count(*) INTO v_count FROM claim_ai_turn_jobs(10);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'a turn was claimed before its debounce ended';
  END IF;

  UPDATE ai_turn_jobs SET created_at = now() - interval '28 seconds' WHERE id = v_first;
  PERFORM enqueue_ai_turn(v_a, v_conv, 5000);
  IF (SELECT run_at FROM ai_turn_jobs WHERE id = v_first) <> now() + interval '2 seconds' THEN
    RAISE EXCEPTION 'the debounce is not capped at 30 seconds from the first message';
  END IF;

  UPDATE ai_turn_jobs SET run_at = now() WHERE id = v_first;
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  IF v_job.job_id IS DISTINCT FROM v_first OR v_job.attempts <> 1 OR v_job.interrupted THEN
    RAISE EXCEPTION 'the due turn was not claimed as expected: %', v_job;
  END IF;

  -- A second message while the first turn is running.
  INSERT INTO messages (conversation_id, sender_type, content_text) VALUES (v_conv, 'customer', 'one more thing');
  v_second := enqueue_ai_turn(v_a, v_conv, 0);
  IF v_second IS NULL OR v_second = v_first THEN
    RAISE EXCEPTION 'a message received during a turn did not queue its own';
  END IF;
  SELECT count(*) INTO v_count FROM claim_ai_turn_jobs(10);
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'two turns ran at once on the same conversation';
  END IF;

  v_text := commit_ai_lead_turn(v_first, 1, '{"outcome":"continue","messages":[{"text":"hi"}]}', NULL);
  IF v_text <> 'stale' OR (SELECT status FROM ai_turn_jobs WHERE id = v_first) <> 'done' THEN
    RAISE EXCEPTION 'an outdated reply was not dropped: %', v_text;
  END IF;
  IF (SELECT ai_reply_count FROM conversations WHERE id = v_conv) <> 0 THEN
    RAISE EXCEPTION 'a dropped reply used up a reply slot';
  END IF;

  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  IF v_job.job_id IS DISTINCT FROM v_second THEN
    RAISE EXCEPTION 'the second turn was not claimed after the first ended';
  END IF;
  v_text := commit_ai_lead_turn(v_second, 2,
    '{"outcome":"continue","messages":[{"text":"hi"},{"text":"got a site?"}],"summary":"s1","profile":{"need":"site"}}', NULL);
  IF v_text <> 'send' THEN
    RAISE EXCEPTION 'a valid turn was refused: %', v_text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM ai_lead_states
    WHERE conversation_id = v_conv AND answered_inbound = 2
      AND summary = 's1' AND profile = '{"need":"site"}'
  ) OR NOT EXISTS (
    SELECT 1 FROM conversations
    WHERE id = v_conv AND ai_reply_count = 1 AND NOT ai_autoreply_disabled AND ai_handoff_summary IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM ai_turn_jobs
    WHERE id = v_second AND phase = 'send' AND status = 'running' AND attempts = 1
      AND messages = '[{"text":"hi"},{"text":"got a site?"}]' AND sent = 0
  ) THEN
    RAISE EXCEPTION 'the committed turn was not stored correctly';
  END IF;

  v_text := commit_ai_lead_turn(v_second, 2, '{"outcome":"continue","messages":[{"text":"hi"}]}', NULL);
  IF v_text <> 'lost' THEN
    RAISE EXCEPTION 'the same turn was committed twice: %', v_text;
  END IF;

  -- The process dies after the first message: reclaimed, but flagged, and
  -- knowing where it was.
  UPDATE ai_turn_jobs SET sent = 1, locked_at = now() - interval '4 minutes' WHERE id = v_second;
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  IF v_job.job_id IS DISTINCT FROM v_second OR NOT v_job.interrupted OR v_job.phase <> 'send'
     OR v_job.sent <> 1 OR jsonb_array_length(v_job.messages) <> 2 THEN
    RAISE EXCEPTION 'an interrupted send was not flagged: %', v_job;
  END IF;

  -- What is left waits for a retry when the lead writes again: start over.
  UPDATE ai_turn_jobs
  SET status = 'queued', attempts = 3, run_at = now() + interval '4 minutes',
      created_at = now() - interval '5 minutes'
  WHERE id = v_second;
  PERFORM enqueue_ai_turn(v_a, v_conv, 5000);
  IF NOT EXISTS (
    SELECT 1 FROM ai_turn_jobs
    WHERE id = v_second AND phase = 'decide' AND messages IS NULL AND sent = 0 AND outcome IS NULL
      AND attempts = 0 AND created_at = now() AND run_at = now() + interval '5 seconds'
  ) THEN
    RAISE EXCEPTION 'a new message did not restart a turn waiting for a retry';
  END IF;
  UPDATE ai_turn_jobs SET status = 'done' WHERE id = v_second;

  -- Same messages again: already answered.
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  v_text := commit_ai_lead_turn(v_job.job_id, 2, '{"outcome":"continue","messages":[{"text":"again"}]}', NULL);
  IF v_text <> 'answered' THEN
    RAISE EXCEPTION 'an answered message was answered again: %', v_text;
  END IF;

  -- A newer message with no turn of its own: this one runs again.
  INSERT INTO messages (conversation_id, sender_type, content_text) VALUES (v_conv, 'customer', 'third');
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(10);
  INSERT INTO messages (conversation_id, sender_type, content_text) VALUES (v_conv, 'customer', 'fourth');
  v_text := commit_ai_lead_turn(v_job.job_id, 3, '{"outcome":"continue","messages":[{"text":"x"}]}', NULL);
  IF v_text <> 'stale' OR NOT EXISTS (
    SELECT 1 FROM ai_turn_jobs WHERE id = v_job.job_id AND status = 'queued' AND attempts = 0
  ) THEN
    RAISE EXCEPTION 'an outdated turn with no successor was not queued again: %', v_text;
  END IF;
END;
$$;

-- Outcomes and human takeover.
DO $$
DECLARE
  v_a      UUID := current_setting('ci.account_a')::uuid;
  v_owner  UUID := 'a0000000-0000-4000-8000-000000000001';
  v_conv   UUID;
  v_job    RECORD;
  v_text   TEXT;
BEGIN
  v_conv := 'd0000000-0000-4000-8000-000000000002';
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(1, v_conv);
  v_text := commit_ai_lead_turn(v_job.job_id, 1,
    '{"outcome":"qualified","messages":[{"text":"a colleague will write"}],"summary":"wants a site","profile":{}}', v_owner);
  IF v_text <> 'send' OR NOT EXISTS (
    SELECT 1 FROM conversations
    WHERE id = v_conv AND ai_autoreply_disabled AND assigned_agent_id = v_owner
      AND ai_handoff_summary = 'wants a site' AND status = 'open'
  ) THEN
    RAISE EXCEPTION 'a qualified lead was not handed over: %', v_text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM notifications
    WHERE conversation_id = v_conv AND user_id = v_owner AND type = 'conversation_assigned'
  ) THEN
    RAISE EXCEPTION 'the assigned agent was not notified';
  END IF;

  -- Pending effects survive the next turn in the same conversation.
  UPDATE ai_turn_jobs SET status = 'queued', phase = 'effects' WHERE id = v_job.job_id;
  UPDATE conversations SET ai_autoreply_disabled = false, assigned_agent_id = NULL WHERE id = v_conv;
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  IF (SELECT phase FROM ai_turn_jobs WHERE id = v_job.job_id) <> 'effects'
     OR (SELECT count(*) FROM ai_turn_jobs WHERE conversation_id = v_conv AND status = 'queued') <> 2 THEN
    RAISE EXCEPTION 'a new message overwrote effects that were still pending';
  END IF;

  v_conv := 'd0000000-0000-4000-8000-000000000003';
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(1, v_conv);
  v_text := commit_ai_lead_turn(v_job.job_id, 1,
    '{"outcome":"opted_out","messages":[{"text":"ok, bye"}],"summary":"not interested","handoff_note":"Opted out. not interested"}', v_owner);
  IF v_text <> 'send' OR NOT EXISTS (
    SELECT 1 FROM conversations
    WHERE id = v_conv AND ai_autoreply_disabled AND assigned_agent_id IS NULL AND status = 'closed'
      AND ai_handoff_summary = 'Opted out. not interested'
  ) THEN
    RAISE EXCEPTION 'an opted-out lead was not closed: %', v_text;
  END IF;
  -- The same STOP holds for everything else that writes to the contact.
  IF NOT EXISTS (
    SELECT 1 FROM contacts
    WHERE id = 'c0000000-0000-4000-8000-000000000003'
      AND opted_out_via = 'ai' AND opted_out_at = now()
  ) THEN
    RAISE EXCEPTION 'an opted-out lead can still be written to';
  END IF;
  -- It takes the place of WhatsApp's narrower refusal, not of a STOP.
  UPDATE contacts SET opted_out_via = 'whatsapp' WHERE id = 'c0000000-0000-4000-8000-000000000003';
  UPDATE ai_lead_states SET outcome = 'opted_out' WHERE conversation_id = v_conv;
  IF (SELECT opted_out_via FROM contacts WHERE id = 'c0000000-0000-4000-8000-000000000003') <> 'ai' THEN
    RAISE EXCEPTION 'the refusal of marketing hid a STOP';
  END IF;
  UPDATE contacts SET opted_out_via = 'message' WHERE id = 'c0000000-0000-4000-8000-000000000003';
  UPDATE ai_lead_states SET outcome = 'opted_out' WHERE conversation_id = v_conv;
  IF (SELECT opted_out_via FROM contacts WHERE id = 'c0000000-0000-4000-8000-000000000003') <> 'message' THEN
    RAISE EXCEPTION 'the agent rewrote how a STOP was known';
  END IF;
  IF EXISTS (
    SELECT 1 FROM contacts
    WHERE opted_out_at IS NOT NULL AND id <> 'c0000000-0000-4000-8000-000000000003'
  ) THEN
    RAISE EXCEPTION 'a STOP marked another contact';
  END IF;

  v_conv := 'd0000000-0000-4000-8000-000000000004';
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(1, v_conv);
  UPDATE conversations SET assigned_agent_id = v_owner WHERE id = v_conv;
  v_text := commit_ai_lead_turn(v_job.job_id, 1, '{"outcome":"continue","messages":[{"text":"hi"}]}', NULL);
  IF v_text <> 'stopped' OR (SELECT assigned_agent_id FROM conversations WHERE id = v_conv) <> v_owner THEN
    RAISE EXCEPTION 'the agent spoke over a person: %', v_text;
  END IF;

  v_conv := 'd0000000-0000-4000-8000-000000000005';
  PERFORM enqueue_ai_turn(v_a, v_conv, 0);
  SELECT * INTO v_job FROM claim_ai_turn_jobs(1, v_conv);
  UPDATE conversations SET ai_autoreply_disabled = true WHERE id = v_conv;
  v_text := commit_ai_lead_turn(v_job.job_id, 1, '{"outcome":"continue","messages":[{"text":"hi"}]}', NULL);
  IF v_text <> 'stopped' THEN
    RAISE EXCEPTION 'the agent spoke after being paused: %', v_text;
  END IF;

  BEGIN
    INSERT INTO ai_lead_states (conversation_id, account_id, outcome) VALUES (v_conv, v_a, 'maybe');
    RAISE EXCEPTION 'an unknown outcome was stored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- One call per contact and time, whoever asks for it and however often.
  INSERT INTO appointments (account_id, contact_id, starts_at, booked_by)
  VALUES (v_a, 'c0000000-0000-4000-8000-000000000001', '2027-01-04 11:30+00', 'agent');
  BEGIN
    INSERT INTO appointments (account_id, contact_id, starts_at, booked_by)
    VALUES (v_a, 'c0000000-0000-4000-8000-000000000001', '2027-01-04 12:30+01', 'contact');
    RAISE EXCEPTION 'the same call was booked twice';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  UPDATE appointments SET status = 'cancelled';
  INSERT INTO appointments (account_id, contact_id, starts_at, booked_by)
  VALUES (v_a, 'c0000000-0000-4000-8000-000000000001', '2027-01-04 11:30+00', 'contact');
END;
$$;

-- Whoever wrote and has no turn, because the process died before queuing it.
DO $$
DECLARE
  v_a    UUID := current_setting('ci.account_a')::uuid;
  v_conv UUID := 'd0000000-0000-4000-8000-000000000007';
  v_case TEXT[];
BEGIN
  INSERT INTO ai_configs (account_id, provider, model, api_key, is_active, auto_reply_enabled, auto_reply_mode)
  VALUES (v_a, 'openai', 'm', 'k', true, true, 'qualify');
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000001', v_a, '15550000007');
  INSERT INTO conversations (id, user_id, account_id, contact_id)
  VALUES (v_conv, 'a0000000-0000-4000-8000-000000000001', v_a, 'c0000000-0000-4000-8000-000000000007');
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES (v_conv, 'customer', 'anybody there?', now() - interval '5 minutes');

  -- One change at a time, and taken back.
  FOREACH v_case SLICE 1 IN ARRAY ARRAY[
    ['who has just written', $c$UPDATE conversations SET last_inbound_at = now() - interval '1 minute'$c$],
    ['who wrote long ago', $c$UPDATE conversations SET last_inbound_at = now() - interval '16 minutes'$c$],
    ['who got an answer', $c$INSERT INTO messages (conversation_id, sender_type, content_text)
      VALUES ('d0000000-0000-4000-8000-000000000007', 'bot', 'here I am')$c$],
    ['who is about to hear from an automation', $c$WITH a AS (
        INSERT INTO automations (user_id, account_id, name, trigger_type)
        VALUES ('a0000000-0000-4000-8000-000000000001', current_setting('ci.account_a')::uuid, 'Prices', 'keyword_match')
        RETURNING id
      )
      INSERT INTO automation_pending_executions (automation_id, user_id, account_id, contact_id, next_step_position, run_at)
      SELECT id, 'a0000000-0000-4000-8000-000000000001', current_setting('ci.account_a')::uuid,
             'c0000000-0000-4000-8000-000000000007', 1, now() + interval '5 minutes' FROM a$c$],
    ['who has nothing left to be answered', $c$INSERT INTO ai_lead_states (conversation_id, account_id, answered_inbound)
      VALUES ('d0000000-0000-4000-8000-000000000007', current_setting('ci.account_a')::uuid, 1)$c$],
    ['who has a turn queued', $c$INSERT INTO ai_turn_jobs (conversation_id, account_id, created_at)
      VALUES ('d0000000-0000-4000-8000-000000000007', current_setting('ci.account_a')::uuid, now() - interval '1 hour')$c$],
    ['who had their turn', $c$INSERT INTO ai_turn_jobs (conversation_id, account_id, status)
      VALUES ('d0000000-0000-4000-8000-000000000007', current_setting('ci.account_a')::uuid, 'cancelled')$c$],
    ['who is with a person', $c$UPDATE conversations SET assigned_agent_id = 'a0000000-0000-4000-8000-000000000001'$c$],
    ['where the agent is paused', $c$UPDATE conversations SET ai_autoreply_disabled = true$c$],
    ['where the chat is closed', $c$UPDATE conversations SET status = 'closed'$c$],
    ['where the agent is off', $c$UPDATE ai_configs SET auto_reply_enabled = false$c$],
    ['where the agent only answers questions', $c$UPDATE ai_configs SET auto_reply_mode = 'answer'$c$]
  ] LOOP
    BEGIN
      EXECUTE v_case[2];
      IF enqueue_lost_ai_turns() <> 0 THEN
        RAISE EXCEPTION 'a turn was queued for %', v_case[1];
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
  END LOOP;

  IF enqueue_lost_ai_turns() <> 1 OR (SELECT count(*) FROM claim_ai_turn_jobs(10, v_conv)) <> 1 THEN
    RAISE EXCEPTION 'a message with no turn stays without an answer';
  END IF;
  UPDATE ai_turn_jobs SET status = 'cancelled' WHERE conversation_id = v_conv;
  IF enqueue_lost_ai_turns() <> 0 THEN
    RAISE EXCEPTION 'the same message was queued twice';
  END IF;
END;
$$;

-- Clients read their own account's leads, and nothing else.
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  IF (SELECT count(*) FROM ai_lead_states) = 0 THEN
    RAISE EXCEPTION 'a member cannot read the lead states of their account';
  END IF;
  BEGIN
    UPDATE ai_lead_states SET summary = 'forged';
    RAISE EXCEPTION 'a client rewrote a lead state';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM appointments) <> 2 THEN
    RAISE EXCEPTION 'a member cannot read the calls of their account';
  END IF;
  BEGIN
    UPDATE appointments SET status = 'booked';
    RAISE EXCEPTION 'a client rewrote a call';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM ai_turn_jobs;
    RAISE EXCEPTION 'a client can read the turn queue';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM claim_ai_turn_jobs(1);
    RAISE EXCEPTION 'a client can claim turns';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM enqueue_ai_turn(current_setting('ci.account_a')::uuid, 'd0000000-0000-4000-8000-000000000001', 0);
    RAISE EXCEPTION 'a client can queue turns';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM commit_ai_lead_turn(gen_random_uuid(), 0, '{}', NULL);
    RAISE EXCEPTION 'a client can commit turns';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

DO $$
BEGIN
  IF (SELECT count(*) FROM ai_lead_states) <> 0 THEN
    RAISE EXCEPTION 'another account can read these lead states';
  END IF;
  IF (SELECT count(*) FROM appointments) <> 0 THEN
    RAISE EXCEPTION 'another account can read these calls';
  END IF;
  RAISE NOTICE 'lead agent checks passed';
END;
$$;

ROLLBACK;
