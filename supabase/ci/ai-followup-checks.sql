-- Who gets a follow-up, and who does not (migrations 081 and 093), run by
-- `.github/workflows/migrations.yml` against the freshly migrated
-- database. One lead who is due, then one change at a time. Everything
-- happens in one transaction and is rolled back, so now() stands still.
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
                          auto_reply_mode, followup_steps)
  VALUES (v_a, 'openai', 'm', 'k', true, true, 'qualify',
          '[{"hours":48,"template":"first","language":"it","variables":{}},
            {"hours":72,"template":"second","language":"it","variables":{}}]');
  INSERT INTO message_templates (user_id, account_id, name, language, body_text, status)
  VALUES (v_owner, v_a, 'first', 'it', 'Ciao', 'APPROVED'),
         (v_owner, v_a, 'second', 'it', 'Ciao', 'APPROVED'),
         (v_owner, v_a, 'earlier', 'it', 'Ciao', 'APPROVED'),
         (v_owner, v_a, 'third', 'it', 'Ciao', 'APPROVED'),
         (v_owner, v_a, 'fourth', 'it', 'Ciao', 'APPROVED'),
         (v_owner, v_a, 'fifth', 'it', 'Ciao', 'APPROVED');

  -- Wrote 50 hours ago, got an answer a minute later, and then silence.
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000001', v_owner, v_a, '15550000001');
  INSERT INTO conversations (id, user_id, account_id, contact_id, last_message_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_owner, v_a,
          'c0000000-0000-4000-8000-000000000001', now() - interval '2999 minutes');
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'hello', now() - interval '3000 minutes'),
         ('d0000000-0000-4000-8000-000000000001', 'bot', 'hi, what do you need?', now() - interval '2999 minutes');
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

-- Make a change, see which template is handed out, and take the change back.
CREATE FUNCTION pg_temp.expect(p_case text, p_template text, p_change text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_template text;
BEGIN
  BEGIN
    EXECUTE p_change;
    SELECT step ->> 'template' INTO v_template
    FROM claim_ai_followup(current_setting('ci.account_a')::uuid);
    RAISE EXCEPTION USING ERRCODE = 'ZZ001', MESSAGE = COALESCE(v_template, 'nothing');
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN
    v_template := SQLERRM;
  END;
  IF v_template IS DISTINCT FROM COALESCE(p_template, 'nothing') THEN
    RAISE EXCEPTION '%: % was handed out instead of %', p_case, v_template, COALESCE(p_template, 'nothing');
  END IF;
END;
$$;

SELECT pg_temp.expect('two days of silence', 'first', 'SELECT 1');
SELECT pg_temp.expect('not yet two days', NULL,
  $$UPDATE messages SET created_at = now() - interval '47 hours' WHERE sender_type = 'bot'$$);
SELECT pg_temp.expect('silent long before this was switched on', NULL,
  $$UPDATE messages SET created_at = now() - interval '60 days' WHERE sender_type = 'bot';
    UPDATE messages SET created_at = now() - interval '61 days' WHERE sender_type = 'customer';
    UPDATE conversations SET last_inbound_at = now() - interval '61 days', last_message_at = now() - interval '20 hours';
    INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
    VALUES ('d0000000-0000-4000-8000-000000000001', 'bot', 'yesterday''s broadcast', now() - interval '20 hours')$$);

-- What stops them.
SELECT pg_temp.expect('they answered', NULL,
  $$INSERT INTO messages (conversation_id, sender_type, content_text)
    VALUES ('d0000000-0000-4000-8000-000000000001', 'customer', 'here I am')$$);
SELECT pg_temp.expect('they wrote STOP', NULL,
  $$UPDATE contacts SET opted_out_at = now(), opted_out_via = 'message'$$);
SELECT pg_temp.expect('they refused marketing', NULL,
  $$UPDATE contacts SET opted_out_at = now(), opted_out_via = 'whatsapp'$$);
SELECT pg_temp.expect('they booked a call', NULL,
  $$INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() + interval '1 day', 'contact', 'booked' FROM contacts$$);
SELECT pg_temp.expect('the call was yesterday', NULL,
  $$INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() - interval '1 day', 'contact', 'booked' FROM contacts$$);
SELECT pg_temp.expect('they cancelled the call', 'first',
  $$INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() + interval '1 day', 'contact', 'cancelled' FROM contacts$$);
SELECT pg_temp.expect('a person has the chat', NULL,
  $$UPDATE conversations SET assigned_agent_id = 'a0000000-0000-4000-8000-000000000001'$$);
SELECT pg_temp.expect('the agent is paused there', NULL,
  $$UPDATE conversations SET ai_autoreply_disabled = true$$);
-- What people write pauses the agent only while it is on.
CREATE FUNCTION pg_temp.we_wrote(p_sender uuid, p_type text, p_ago interval DEFAULT '2990 minutes')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO messages (conversation_id, sender_type, sender_id, content_type, content_text, created_at)
  VALUES ('d0000000-0000-4000-8000-000000000001', 'agent', p_sender, p_type, 'talk to you on Thursday',
          now() - p_ago);
$$;
SELECT pg_temp.expect('a person answered while the agent was off', NULL,
  $$SELECT pg_temp.we_wrote('a0000000-0000-4000-8000-000000000001', 'text')$$);
SELECT pg_temp.expect('a person had answered them before they last wrote', 'first',
  $$SELECT pg_temp.we_wrote('a0000000-0000-4000-8000-000000000001', 'text', '3010 minutes')$$);
SELECT pg_temp.expect('a person only sent them a template', 'first',
  $$SELECT pg_temp.we_wrote('a0000000-0000-4000-8000-000000000001', 'template')$$);
SELECT pg_temp.expect('another program wrote to them through the API', 'first',
  $$SELECT pg_temp.we_wrote(NULL, 'text')$$);
SELECT pg_temp.expect('the chat is closed', NULL, $$UPDATE conversations SET status = 'closed'$$);
SELECT pg_temp.expect('the deal was closed meanwhile', NULL,
  $$INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, status)
    SELECT user_id, account_id, 'e0000000-0000-4000-8000-000000000001',
           'e0000000-0000-4000-8000-000000000002', id, 'Site', 'lost' FROM contacts$$);
SELECT pg_temp.expect('an older deal was closed', 'first',
  $$INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title, status, closed_at)
    SELECT user_id, account_id, 'e0000000-0000-4000-8000-000000000001',
           'e0000000-0000-4000-8000-000000000002', id, 'Site', 'won', now() - interval '60 days' FROM contacts$$);
SELECT pg_temp.expect('a flow is talking to them', NULL,
  $$INSERT INTO flow_runs (flow_id, user_id, account_id, contact_id, status)
    SELECT 'f0000000-0000-4000-8000-000000000001', user_id, account_id, id, 'active' FROM contacts$$);
SELECT pg_temp.expect('something else was sent this morning', NULL,
  $$UPDATE conversations SET last_message_at = now() - interval '2 hours'$$);
SELECT pg_temp.expect('Meta has not approved the template', NULL,
  $$UPDATE message_templates SET status = 'PENDING' WHERE name = 'first'$$);
SELECT pg_temp.expect('the template is in another language', NULL,
  $$UPDATE message_templates SET language = 'en' WHERE name = 'first'$$);
SELECT pg_temp.expect('the agent only answers questions', NULL,
  $$UPDATE ai_configs SET auto_reply_mode = 'answer'$$);
SELECT pg_temp.expect('automatic replies are off', NULL,
  $$UPDATE ai_configs SET auto_reply_enabled = false$$);

-- Who counts as a lead.
CREATE FUNCTION pg_temp.never_wrote() RETURNS void LANGUAGE sql AS $$
  DELETE FROM ai_lead_states;
  DELETE FROM messages WHERE sender_type = 'customer';
  UPDATE conversations SET last_inbound_at = NULL;
$$;
CREATE FUNCTION pg_temp.fill_form(p_ago interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO lead_intakes (account_id, contact_id, external_id, external_id_kind, segment, tags, phone,
                            raw_payload, created_at)
  SELECT account_id, id, 'lead-1', 'content_hash', 'site', '{form:ad,segment:site}', phone, '{}',
         now() - p_ago FROM contacts;
$$;
-- The website or the calendar, after that: it joins the deal they have.
CREATE FUNCTION pg_temp.fill_another(p_ago interval, p_tags text[]) RETURNS void LANGUAGE sql AS $$
  INSERT INTO lead_intakes (account_id, contact_id, external_id, external_id_kind, segment, tags, phone,
                            raw_payload, created_at)
  SELECT account_id, id, 'lead-2', 'content_hash', 'site', p_tags, phone, '{}', now() - p_ago FROM contacts;
$$;
SELECT pg_temp.expect('only ever got a broadcast', NULL, 'SELECT pg_temp.never_wrote()');
SELECT pg_temp.expect('never answered the welcome, sent just before the form was recorded', 'first',
  $$SELECT pg_temp.never_wrote(), pg_temp.fill_form('2998 minutes')$$);
SELECT pg_temp.expect('never answered the welcome, sent an hour after the form', 'first',
  $$SELECT pg_temp.never_wrote(), pg_temp.fill_form('51 hours')$$);
SELECT pg_temp.expect('the same, a month later', 'first',
  $$UPDATE ai_configs SET followup_steps = '[{"hours":720,"template":"first","language":"it"}]';
    SELECT pg_temp.never_wrote(), pg_temp.fill_form('721 hours');
    UPDATE messages SET created_at = now() - interval '720 hours';
    UPDATE conversations SET last_message_at = now() - interval '720 hours'$$);
SELECT pg_temp.expect('the welcome never arrived', NULL,
  $$SELECT pg_temp.never_wrote(), pg_temp.fill_form('51 hours'); UPDATE messages SET status = 'failed'$$);
SELECT pg_temp.expect('just filled in another form', NULL, $$SELECT pg_temp.fill_form('1 hour')$$);
SELECT pg_temp.expect('went on to the website after the welcome', 'first',
  $$SELECT pg_temp.never_wrote(), pg_temp.fill_form('2998 minutes'), pg_temp.fill_another('2980 minutes', '{form:site}')$$);
SELECT pg_temp.expect('booked a call after the welcome and called it off', 'first',
  $$SELECT pg_temp.never_wrote(), pg_temp.fill_form('2998 minutes'), pg_temp.fill_another('2980 minutes', '{}');
    INSERT INTO appointments (account_id, contact_id, starts_at, booked_by, status)
    SELECT account_id, id, now() + interval '1 day', 'contact', 'cancelled' FROM contacts$$);
SELECT pg_temp.expect('was never answered by the agent', NULL,
  $$UPDATE ai_lead_states SET answered_inbound = 0$$);

-- One after the other, each of them once.
CREATE FUNCTION pg_temp.already_sent(p_templates text[], p_ago interval) RETURNS void LANGUAGE sql AS $$
  UPDATE ai_lead_states SET followups_sent = p_templates, next_followup_at = now() - p_ago + interval '12 hours';
$$;
CREATE FUNCTION pg_temp.silent_for(p_silence interval) RETURNS void LANGUAGE sql AS $$
  UPDATE messages SET created_at = now() - p_silence WHERE sender_type = 'bot';
  UPDATE messages SET created_at = now() - p_silence - interval '1 minute' WHERE sender_type = 'customer';
  UPDATE conversations SET last_inbound_at = now() - p_silence - interval '1 minute';
$$;
SELECT pg_temp.expect('the second is a day after the first', 'second',
  $$SELECT pg_temp.silent_for('73 hours'), pg_temp.already_sent('{first}', '25 hours')$$);
SELECT pg_temp.expect('the second waits for its time', NULL, $$SELECT pg_temp.already_sent('{first}', '2 hours')$$);
SELECT pg_temp.expect('the first was late', NULL,
  $$SELECT pg_temp.silent_for('73 hours'), pg_temp.already_sent('{first}', '1 hour')$$);
SELECT pg_temp.expect('no third', NULL,
  $$SELECT pg_temp.silent_for('73 hours'), pg_temp.already_sent('{first,second}', '25 hours')$$);
SELECT pg_temp.expect('one was added before the one they got', 'second',
  $$UPDATE ai_configs SET followup_steps =
      '[{"hours":24,"template":"earlier","language":"it"}]'::jsonb || followup_steps;
    SELECT pg_temp.silent_for('73 hours'), pg_temp.already_sent('{first}', '25 hours')$$);
SELECT pg_temp.expect('the one they got was taken away', 'second',
  $$UPDATE ai_configs SET followup_steps = followup_steps - 0;
    SELECT pg_temp.silent_for('73 hours'), pg_temp.already_sent('{first}', '25 hours')$$);
SELECT pg_temp.expect('silent again after an answer: not the first again', NULL,
  $$SELECT pg_temp.already_sent('{first}', '100 hours')$$);
SELECT pg_temp.expect('a new form starts over', 'first',
  $$SELECT pg_temp.already_sent('{first,second}', '30 days'), pg_temp.fill_form('51 hours')$$);

-- Five of them reach four weeks of silence, for somebody who only ever filled
-- in the form.
CREATE FUNCTION pg_temp.five(p_sent text[], p_silence interval, p_since_last interval) RETURNS void LANGUAGE sql AS $$
  UPDATE ai_configs SET followup_steps =
    '[{"hours":48,"template":"first","language":"it"}, {"hours":72,"template":"second","language":"it"},
      {"hours":168,"template":"third","language":"it"}, {"hours":336,"template":"fourth","language":"it"},
      {"hours":672,"template":"fifth","language":"it"}]';
  SELECT pg_temp.never_wrote(), pg_temp.fill_form(p_silence + interval '1 minute');
  UPDATE messages SET created_at = now() - p_silence;
  UPDATE conversations SET last_message_at = now() - p_since_last;
  INSERT INTO ai_lead_states (conversation_id, account_id, followups_sent, next_followup_at)
  SELECT id, account_id, p_sent, now() - p_since_last + interval '12 hours' FROM conversations;
$$;
SELECT pg_temp.expect('the third after a week', 'third',
  $$SELECT pg_temp.five('{first,second}', '169 hours', '97 hours')$$);
SELECT pg_temp.expect('the fifth after four weeks', 'fifth',
  $$SELECT pg_temp.five('{first,second,third,fourth}', '673 hours', '337 hours')$$);
SELECT pg_temp.expect('no sixth', NULL,
  $$SELECT pg_temp.five('{first,second,third,fourth,fifth}', '700 hours', '28 hours')$$);
-- They come in order, each within two days of its time: whoever missed one
-- gets none of those after it.
SELECT pg_temp.expect('the first was missed', NULL,
  $$SELECT pg_temp.five('{}', '169 hours', '169 hours')$$);

DO $$
DECLARE
  v_a   UUID := current_setting('ci.account_a')::uuid;
  v_due RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM claim_ai_followup(current_setting('ci.account_b')::uuid)) THEN
    RAISE EXCEPTION 'a follow-up was handed to another account';
  END IF;
  SELECT * INTO v_due FROM claim_ai_followup(v_a);
  IF v_due.conversation_id <> 'd0000000-0000-4000-8000-000000000001'
     OR v_due.contact_id <> 'c0000000-0000-4000-8000-000000000001'
     OR v_due.step ->> 'template' <> 'first' THEN
    RAISE EXCEPTION 'the wrong follow-up was handed out: %', v_due;
  END IF;
  IF EXISTS (SELECT 1 FROM claim_ai_followup(v_a)) THEN
    RAISE EXCEPTION 'the same follow-up was handed out twice';
  END IF;
  -- Given back, as after an outage: it waits, then it is the first again.
  UPDATE ai_lead_states SET followups_sent = v_due.sent_before, next_followup_at = now() + interval '30 minutes';
  IF EXISTS (SELECT 1 FROM claim_ai_followup(v_a)) THEN
    RAISE EXCEPTION 'a follow-up given back was handed out at once';
  END IF;
  -- Nobody else waits because of that.
  INSERT INTO contacts (id, user_id, account_id, phone)
  SELECT 'c0000000-0000-4000-8000-000000000002', user_id, v_a, '15550000002' FROM contacts;
  INSERT INTO conversations (id, user_id, account_id, contact_id, last_message_at)
  SELECT 'd0000000-0000-4000-8000-000000000002', user_id, v_a,
         'c0000000-0000-4000-8000-000000000002', last_message_at + interval '1 minute' FROM conversations;
  INSERT INTO messages (conversation_id, sender_type, content_text, created_at)
  SELECT 'd0000000-0000-4000-8000-000000000002', sender_type, content_text, created_at FROM messages;
  INSERT INTO ai_lead_states (conversation_id, account_id, answered_inbound)
  VALUES ('d0000000-0000-4000-8000-000000000002', v_a, 1);
  SELECT * INTO v_due FROM claim_ai_followup(v_a);
  IF v_due.conversation_id IS DISTINCT FROM 'd0000000-0000-4000-8000-000000000002' THEN
    RAISE EXCEPTION 'a follow-up that waits held back another one: %', v_due;
  END IF;
  UPDATE ai_lead_states SET next_followup_at = now()
  WHERE conversation_id = 'd0000000-0000-4000-8000-000000000001';
  IF (SELECT step ->> 'template' FROM claim_ai_followup(v_a)) IS DISTINCT FROM 'first' THEN
    RAISE EXCEPTION 'a follow-up given back was lost';
  END IF;
  BEGIN
    UPDATE ai_configs SET followup_steps = '{}';
    RAISE EXCEPTION 'follow-up steps of the wrong shape were stored';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM claim_ai_followup(gen_random_uuid());
  RAISE EXCEPTION 'a client can hand out follow-ups';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'follow-up checks passed';
END;
$$;

ROLLBACK;
