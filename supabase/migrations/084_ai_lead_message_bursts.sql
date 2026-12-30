-- ============================================================
-- 084 — REPLIES IN SEVERAL MESSAGES
-- ============================================================
-- The lead agent writes the way people do in a chat: a few short messages,
-- one after the other. The job keeps them all and how far it got, so that a
-- crash halfway neither repeats one nor loses the others.

ALTER TABLE ai_turn_jobs
  -- [{ "text": "..." }] in the order they go out, in place of `reply`. Set
  -- by commit_ai_lead_turn, cleared once the job is over.
  ADD COLUMN IF NOT EXISTS messages jsonb,
  -- How many have left for sure. Written right before the next one is handed
  -- to WhatsApp: after a crash, only that one is in doubt.
  ADD COLUMN IF NOT EXISTS sent smallint NOT NULL DEFAULT 0;
ALTER TABLE ai_turn_jobs DROP COLUMN IF EXISTS reply;

-- The three functions of migration 078 that knew `reply`, otherwise as they
-- were: see there for what they do.
CREATE OR REPLACE FUNCTION public.enqueue_ai_turn(
  p_account_id      uuid,
  p_conversation_id uuid,
  p_delay_ms        integer
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO ai_turn_jobs AS j (account_id, conversation_id, run_at)
  SELECT c.account_id, c.id, now() + make_interval(secs => GREATEST(p_delay_ms, 0) / 1000.0)
  FROM conversations c
  WHERE c.id = p_conversation_id AND c.account_id = p_account_id
  ON CONFLICT (conversation_id) WHERE status = 'queued' AND phase <> 'effects'
  DO UPDATE SET
    created_at = CASE WHEN j.attempts > 0 THEN now() ELSE j.created_at END,
    run_at = CASE WHEN j.attempts > 0 THEN EXCLUDED.run_at
             ELSE LEAST(EXCLUDED.run_at, j.created_at + interval '30 seconds') END,
    attempts = 0,
    phase = 'decide',
    messages = NULL,
    sent = 0,
    outcome = NULL,
    updated_at = now()
  RETURNING j.id;
$$;

-- It returns other columns, so it cannot be replaced.
DROP FUNCTION IF EXISTS public.claim_ai_turn_jobs(integer, uuid);
CREATE FUNCTION public.claim_ai_turn_jobs(
  p_limit           integer,
  p_conversation_id uuid DEFAULT NULL
)
RETURNS TABLE (
  job_id          uuid,
  account_id      uuid,
  conversation_id uuid,
  phase           text,
  attempts        integer,
  messages        jsonb,
  sent            smallint,
  outcome         text,
  created_at      timestamptz,
  interrupted     boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT j.id, j.status = 'running' AS was_running
    FROM ai_turn_jobs j
    WHERE (
        (j.status = 'queued' AND j.run_at <= now())
        OR (j.status = 'running' AND j.locked_at < now() - interval '3 minutes')
      )
      AND (p_conversation_id IS NULL OR j.conversation_id = p_conversation_id)
      AND NOT EXISTS (
        SELECT 1 FROM ai_turn_jobs r
        WHERE r.conversation_id = j.conversation_id
          AND r.id <> j.id
          AND r.status = 'running'
          AND r.locked_at >= now() - interval '3 minutes'
      )
    -- Nobody is waiting for a nudge (migration 086): answers go first.
    ORDER BY j.phase = 'nudge', j.run_at
    LIMIT GREATEST(p_limit, 0)
    FOR UPDATE OF j SKIP LOCKED
  )
  UPDATE ai_turn_jobs j
  SET status = 'running',
      locked_at = now(),
      attempts = j.attempts + 1,
      updated_at = now()
  FROM due
  WHERE j.id = due.id
  RETURNING j.id, j.account_id, j.conversation_id, j.phase, j.attempts, j.messages,
            j.sent, j.outcome, j.created_at, due.was_running;
$$;

CREATE OR REPLACE FUNCTION public.commit_ai_lead_turn(
  p_job_id           uuid,
  p_seen_inbound     integer,
  p_decision         jsonb,
  p_handoff_agent_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job      ai_turn_jobs%ROWTYPE;
  v_conv     conversations%ROWTYPE;
  v_inbound  integer;
  v_answered integer;
  v_outcome  text := p_decision->>'outcome';
  v_summary  text := NULLIF(btrim(p_decision->>'summary'), '');
BEGIN
  SELECT * INTO v_job FROM ai_turn_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.status <> 'running' OR v_job.phase <> 'decide' THEN
    RETURN 'lost';
  END IF;

  -- NO KEY UPDATE: enqueue_ai_turn's foreign key check takes KEY SHARE on
  -- this row, and must not wait for us while we may wait for its index
  -- entry below.
  SELECT * INTO v_conv FROM conversations
  WHERE id = v_job.conversation_id
  FOR NO KEY UPDATE;

  IF v_conv.ai_autoreply_disabled OR v_conv.assigned_agent_id IS NOT NULL THEN
    UPDATE ai_turn_jobs SET status = 'cancelled', updated_at = now() WHERE id = p_job_id;
    RETURN 'stopped';
  END IF;

  SELECT count(*) INTO v_inbound FROM messages
  WHERE conversation_id = v_conv.id AND sender_type = 'customer';
  IF v_inbound > p_seen_inbound THEN
    BEGIN
      UPDATE ai_turn_jobs
      SET status = 'queued', attempts = GREATEST(attempts - 1, 0),
          run_at = now() + interval '2 seconds', updated_at = now()
      WHERE id = p_job_id;
    EXCEPTION WHEN unique_violation THEN
      -- The newer message already queued its own turn.
      UPDATE ai_turn_jobs SET status = 'done', updated_at = now() WHERE id = p_job_id;
    END;
    RETURN 'stale';
  END IF;

  INSERT INTO ai_lead_states (conversation_id, account_id)
  VALUES (v_conv.id, v_conv.account_id)
  ON CONFLICT (conversation_id) DO NOTHING;
  SELECT answered_inbound INTO v_answered FROM ai_lead_states
  WHERE conversation_id = v_conv.id
  FOR UPDATE;
  IF v_answered >= p_seen_inbound THEN
    UPDATE ai_turn_jobs SET status = 'done', updated_at = now() WHERE id = p_job_id;
    RETURN 'answered';
  END IF;

  UPDATE ai_lead_states
  SET profile = COALESCE(p_decision->'profile', profile),
      summary = COALESCE(v_summary, summary),
      outcome = v_outcome,
      handoff_reason = NULLIF(btrim(p_decision->>'handoff_reason'), ''),
      answered_inbound = p_seen_inbound,
      updated_at = now()
  WHERE conversation_id = v_conv.id;

  -- One reply, however many messages it takes.
  UPDATE conversations
  SET ai_reply_count = ai_reply_count + 1,
      ai_autoreply_disabled = v_outcome <> 'continue',
      ai_handoff_summary =
        CASE WHEN v_outcome = 'continue' THEN ai_handoff_summary
             ELSE COALESCE(NULLIF(btrim(p_decision->>'handoff_note'), ''), v_summary) END,
      -- Someone still has to act on these two; the others are over.
      assigned_agent_id =
        CASE WHEN v_outcome IN ('qualified', 'needs_human') THEN p_handoff_agent_id END,
      status =
        CASE WHEN v_outcome IN ('not_qualified', 'opted_out') THEN 'closed' ELSE status END,
      updated_at = now()
  WHERE id = v_conv.id;

  UPDATE ai_turn_jobs
  SET phase = 'send', messages = p_decision->'messages', sent = 0, outcome = v_outcome,
      attempts = 1, locked_at = now(), updated_at = now()
  WHERE id = p_job_id;
  RETURN 'send';
END;
$$;

-- A message is stored first and its turn queued right after. If the process
-- dies in between, nobody would answer it: the cron queues the turn. Each
-- message at most once, and only while its answer is still timely.
CREATE OR REPLACE FUNCTION public.enqueue_lost_ai_turns()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH queued AS (
    INSERT INTO ai_turn_jobs (account_id, conversation_id)
    SELECT c.account_id, c.id
    FROM ai_configs cfg
    JOIN conversations c ON c.account_id = cfg.account_id
    LEFT JOIN ai_lead_states s ON s.conversation_id = c.id
    WHERE cfg.is_active AND cfg.auto_reply_enabled AND cfg.auto_reply_mode = 'qualify'
      AND c.last_inbound_at BETWEEN now() - interval '15 minutes' AND now() - interval '2 minutes'
      AND NOT c.ai_autoreply_disabled AND c.assigned_agent_id IS NULL AND c.status <> 'closed'
      AND NOT EXISTS (
        SELECT 1 FROM ai_turn_jobs j
        WHERE j.conversation_id = c.id
          AND (j.status IN ('queued', 'running') OR j.created_at >= c.last_inbound_at)
      )
      -- A flow or an automation may have answered instead, or be about to.
      AND NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type <> 'customer'
          AND m.status <> 'failed' AND m.created_at >= c.last_inbound_at
      )
      AND NOT EXISTS (
        SELECT 1 FROM automation_pending_executions p
        WHERE p.contact_id = c.contact_id AND p.status IN ('pending', 'running')
          AND p.created_at >= c.last_inbound_at AND p.run_at < p.created_at + interval '1 hour'
      )
      AND COALESCE(s.answered_inbound, 0) < (
        SELECT count(*) FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
      )
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer FROM queued;
$$;

ALTER FUNCTION public.enqueue_lost_ai_turns() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_lost_ai_turns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_lost_ai_turns() TO service_role;

ALTER FUNCTION public.enqueue_ai_turn(uuid, uuid, integer) OWNER TO postgres;
ALTER FUNCTION public.claim_ai_turn_jobs(integer, uuid) OWNER TO postgres;
ALTER FUNCTION public.commit_ai_lead_turn(uuid, integer, jsonb, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_ai_turn_jobs(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_ai_turn_jobs(integer, uuid) TO service_role;
