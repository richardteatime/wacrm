-- ============================================================
-- 078 — AI LEAD AGENT
-- ============================================================
-- Second mode for the AI auto-reply bot. `answer` (the default) is the
-- existing behaviour, untouched. `qualify` holds a conversation with a
-- lead, builds a profile, reaches an outcome and hands over to a person.
--
-- Turns run from a queue instead of inline in the webhook, so a provider
-- outage or a crash is retried rather than lost:
--
--   enqueue_ai_turn       one queued turn per conversation; messages that
--                         arrive close together share it (debounce)
--   claim_ai_turn_jobs    SKIP LOCKED claim, also reclaims stale jobs
--   commit_ai_lead_turn   decides under the conversation lock whether the
--                         reply may still go out
--
-- A job moves through `phase`:
--   decide   ask the model            safe to repeat
--   send     reply handed to WhatsApp NOT safe to repeat blindly
--   effects  tags, deal, alerts       idempotent, safe to repeat

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS auto_reply_mode text NOT NULL DEFAULT 'answer';
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_auto_reply_mode_check;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_auto_reply_mode_check
  CHECK (auto_reply_mode IN ('answer', 'qualify'));

-- What makes a lead a good fit, in the owner's words.
ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS qualify_criteria text;
-- Where a qualified lead's deal goes. The pipeline follows from the stage.
ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS qualified_stage_id uuid
    REFERENCES pipeline_stages(id) ON DELETE SET NULL;

-- ------------------------------------------------------------
-- What the agent knows about the lead, one row per conversation
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_lead_states (
  conversation_id  uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  profile          jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary          text,
  outcome          text NOT NULL DEFAULT 'continue',
  handoff_reason   text,
  -- Customer messages covered by the last committed turn. Compared with
  -- the live count, it tells an unanswered message from an answered one.
  answered_inbound integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_lead_states_profile_shape CHECK (jsonb_typeof(profile) = 'object'),
  CONSTRAINT ai_lead_states_outcome_check
    CHECK (outcome IN ('continue', 'qualified', 'not_qualified', 'needs_human', 'opted_out'))
);

CREATE INDEX IF NOT EXISTS idx_ai_lead_states_account
  ON ai_lead_states (account_id, updated_at DESC);

ALTER TABLE ai_lead_states ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_lead_states_select ON ai_lead_states;
CREATE POLICY ai_lead_states_select ON ai_lead_states FOR SELECT
  USING (is_account_member(account_id));

-- Written by the server only.
REVOKE ALL ON TABLE ai_lead_states FROM anon, authenticated;
GRANT SELECT ON TABLE ai_lead_states TO authenticated;
GRANT ALL ON TABLE ai_lead_states TO service_role;

-- ------------------------------------------------------------
-- Turn queue
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_turn_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  phase           text NOT NULL DEFAULT 'decide',
  status          text NOT NULL DEFAULT 'queued',
  attempts        integer NOT NULL DEFAULT 0,
  run_at          timestamptz NOT NULL DEFAULT now(),
  locked_at       timestamptz,
  -- Set by commit_ai_lead_turn, cleared once the job is over.
  reply           text,
  outcome         text,
  -- Error category only, never provider or customer text.
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_turn_jobs_phase_check CHECK (phase IN ('decide', 'send', 'effects')),
  CONSTRAINT ai_turn_jobs_status_check
    CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled'))
);

-- One queued turn per conversation. `effects` is left out: it belongs to
-- a finished turn and must not be overwritten by the next message.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_turn_jobs_queued_turn
  ON ai_turn_jobs (conversation_id)
  WHERE status = 'queued' AND phase <> 'effects';
CREATE INDEX IF NOT EXISTS idx_ai_turn_jobs_live
  ON ai_turn_jobs (run_at)
  WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_ai_turn_jobs_conversation
  ON ai_turn_jobs (conversation_id);

-- Internal: RLS on, no policy, no client grants.
ALTER TABLE ai_turn_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE ai_turn_jobs FROM anon, authenticated;
GRANT ALL ON TABLE ai_turn_jobs TO service_role;

-- ------------------------------------------------------------
-- Enqueue
-- ------------------------------------------------------------
-- A message arriving while a turn is queued pushes that turn back, up to
-- 30 seconds after the first one. A turn waiting for a retry starts over,
-- and a reply waiting to be re-sent is dropped: this message is newer.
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
    reply = NULL,
    outcome = NULL,
    updated_at = now()
  RETURNING j.id;
$$;

-- ------------------------------------------------------------
-- Claim
-- ------------------------------------------------------------
-- Due jobs, plus jobs left `running` by a process that died. `interrupted`
-- marks the latter: in the `send` phase it means nobody knows whether the
-- message left, so the caller must not send it again.
CREATE OR REPLACE FUNCTION public.claim_ai_turn_jobs(
  p_limit           integer,
  p_conversation_id uuid DEFAULT NULL
)
RETURNS TABLE (
  job_id          uuid,
  account_id      uuid,
  conversation_id uuid,
  phase           text,
  attempts        integer,
  reply           text,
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
    ORDER BY j.run_at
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
  RETURNING j.id, j.account_id, j.conversation_id, j.phase, j.attempts, j.reply,
            j.outcome, j.created_at, due.was_running;
$$;

-- ------------------------------------------------------------
-- Commit
-- ------------------------------------------------------------
-- The model answered without holding any lock, so the conversation may
-- have moved on. Under its row lock:
--   'send'      nothing changed: decision stored, reply may go out
--   'stale'     a newer customer message arrived: the turn runs again
--   'answered'  another turn already covered these messages
--   'stopped'   a person took over, or the agent was switched off
--   'lost'      the job is no longer ours
-- Only 'send' changes the conversation. A final outcome also stops the
-- agent there, so nothing else is sent after the closing message.
-- `handoff_note` is what the colleague reads in the inbox.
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
  SET phase = 'send', reply = p_decision->>'reply', outcome = v_outcome,
      attempts = 1, locked_at = now(), updated_at = now()
  WHERE id = p_job_id;
  RETURN 'send';
END;
$$;

ALTER FUNCTION public.enqueue_ai_turn(uuid, uuid, integer) OWNER TO postgres;
ALTER FUNCTION public.claim_ai_turn_jobs(integer, uuid) OWNER TO postgres;
ALTER FUNCTION public.commit_ai_lead_turn(uuid, integer, jsonb, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_ai_turn(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_ai_turn_jobs(integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commit_ai_lead_turn(uuid, integer, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ai_turn(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_ai_turn_jobs(integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_ai_lead_turn(uuid, integer, jsonb, uuid) TO service_role;

-- ------------------------------------------------------------
-- Alerts when nobody is assigned to take the lead over
-- ------------------------------------------------------------
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_qualified', 'lead_needs_human'));
