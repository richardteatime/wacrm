-- ============================================================
-- 086 — THE AGENT WRITES FIRST TO A LEAD WHO WENT QUIET
-- ============================================================
-- For a day after a lead last wrote, WhatsApp still takes free text. After so
-- many hours without an answer the lead agent picks the chat up again, in its
-- own words. Later than that, it is up to the templates of migration 081.

ALTER TABLE ai_configs
  -- Hours of silence before each time, all counted from when it began.
  ADD COLUMN IF NOT EXISTS nudge_hours smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_nudge_hours_shape;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_nudge_hours_shape
  CHECK (cardinality(nudge_hours) <= 3 AND array_position(nudge_hours, NULL) IS NULL);

ALTER TABLE ai_lead_states
  -- How many times it wrote first since the lead's last message: the one
  -- numbered `nudged_inbound`. After a newer one the count starts over.
  ADD COLUMN IF NOT EXISTS nudges smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nudged_inbound integer;

-- A turn nobody is waiting for. It goes from here to `send` with no outcome,
-- and a new message turns it into a normal one: see enqueue_ai_turn.
ALTER TABLE ai_turn_jobs DROP CONSTRAINT IF EXISTS ai_turn_jobs_phase_check;
ALTER TABLE ai_turn_jobs
  ADD CONSTRAINT ai_turn_jobs_phase_check
  CHECK (phase IN ('decide', 'nudge', 'send', 'effects'));

-- Queue a turn for each lead of an account who has been quiet long enough,
-- and return how many. They count at once: the agent may well decide to say
-- nothing, and is not asked again. The caller checks the hours.
CREATE OR REPLACE FUNCTION public.enqueue_ai_nudges(p_account_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT s.conversation_id, s.answered_inbound, used.nudges
    FROM ai_configs cfg
    JOIN conversations c ON c.account_id = cfg.account_id
    JOIN contacts ct ON ct.id = c.contact_id
    JOIN ai_lead_states s ON s.conversation_id = c.id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN s.nudged_inbound = s.answered_inbound THEN s.nudges ELSE 0 END AS nudges
    ) used
    -- The first thing we wrote after the last thing they did.
    CROSS JOIN LATERAL (
      SELECT min(m.created_at) AS since
      FROM messages m
      WHERE m.conversation_id = c.id AND m.sender_type <> 'customer' AND m.status <> 'failed'
        AND m.created_at > c.last_inbound_at
    ) silence
    WHERE cfg.account_id = p_account_id
      AND cfg.is_active AND cfg.auto_reply_enabled AND cfg.auto_reply_mode = 'qualify'
      AND silence.since + make_interval(hours => cfg.nudge_hours[used.nudges + 1]) <= now()
      -- Half an hour before WhatsApp closes, for retries.
      AND c.last_inbound_at > now() - interval '23 hours 30 minutes'
      AND c.last_message_at < now() - interval '2 hours'
      AND s.outcome = 'continue' AND s.answered_inbound > 0
      AND NOT c.ai_autoreply_disabled AND c.assigned_agent_id IS NULL AND c.status <> 'closed'
      AND ct.opted_out_at IS NULL
      -- Everything they wrote has been answered.
      AND s.answered_inbound = (
        SELECT count(*) FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
      )
      AND NOT EXISTS (
        SELECT 1 FROM ai_turn_jobs j
        WHERE j.conversation_id = c.id AND j.status IN ('queued', 'running')
      )
      -- From here on, as for the templates.
      AND NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type = 'agent' AND m.sender_id IS NOT NULL
          AND m.content_type <> 'template' AND m.status <> 'failed' AND m.created_at >= silence.since
      )
      AND NOT EXISTS (
        SELECT 1 FROM appointments a
        WHERE a.contact_id = c.contact_id AND a.status <> 'cancelled' AND a.starts_at > c.last_inbound_at
      )
      AND NOT EXISTS (
        SELECT 1 FROM deals d
        WHERE d.contact_id = c.contact_id AND d.account_id = c.account_id AND d.closed_at > silence.since
      )
      AND NOT EXISTS (
        SELECT 1 FROM flow_runs r
        WHERE r.contact_id = c.contact_id AND r.account_id = c.account_id AND r.status = 'active'
      )
    ORDER BY c.last_inbound_at
    -- Ten at a time. Many leads can go quiet together, and the model has to
    -- keep up with those who are waiting for an answer.
    LIMIT GREATEST(10 - (
      SELECT count(*) FROM ai_turn_jobs j
      WHERE j.account_id = p_account_id AND j.phase = 'nudge' AND j.status IN ('queued', 'running')
    ), 0)
    FOR NO KEY UPDATE OF s SKIP LOCKED
  ),
  counted AS (
    UPDATE ai_lead_states s
    SET nudges = due.nudges + 1, nudged_inbound = due.answered_inbound, updated_at = now()
    FROM due
    WHERE s.conversation_id = due.conversation_id
    RETURNING s.conversation_id
  ),
  queued AS (
    INSERT INTO ai_turn_jobs (account_id, conversation_id, phase)
    SELECT p_account_id, conversation_id, 'nudge' FROM counted
    ON CONFLICT (conversation_id) WHERE status = 'queued' AND phase <> 'effects' DO NOTHING
    RETURNING id
  )
  SELECT count(*)::integer FROM queued;
$$;

ALTER FUNCTION public.enqueue_ai_nudges(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enqueue_ai_nudges(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_ai_nudges(uuid) TO service_role;
