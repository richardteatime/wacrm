-- ============================================================
-- 093 — FOLLOW-UPS FOR LEADS WHO GO ON TO THE WEBSITE
-- ============================================================
-- The same person may fill in the form of an ad, then that of the website,
-- then book a call. The later ones join the deal they have and start no
-- welcome (see `joinOpenDeal` in src/lib/leads/ingest.ts). Counted as a new
-- form, they would leave the lead without follow-ups: nothing of ours comes
-- after them, so there is no silence to measure. Same function as 081, with
-- one more condition on the forms.

CREATE OR REPLACE FUNCTION public.claim_ai_followup(p_account_id uuid)
RETURNS TABLE (
  conversation_id uuid,
  contact_id      uuid,
  step            jsonb,
  -- `followups_sent` without this one, to give it back.
  sent_before     text[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT c.id, c.contact_id, next.step, sent.templates
    FROM ai_configs cfg
    JOIN conversations c ON c.account_id = cfg.account_id
    JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN ai_lead_states s ON s.conversation_id = c.id
    -- Somebody who fills in a form, even again, is a lead to follow up. Not
    -- when the form only joined a deal in progress, which the tags tell.
    CROSS JOIN LATERAL (
      SELECT max(i.created_at) AS at
      FROM lead_intakes i
      WHERE i.contact_id = c.contact_id AND i.account_id = c.account_id
        AND i.created_at > now() - interval '35 days'
        AND EXISTS (SELECT 1 FROM unnest(i.tags) AS tag WHERE tag LIKE 'segment:%')
    ) form
    CROSS JOIN LATERAL (
      SELECT CASE WHEN form.at > s.next_followup_at THEN '{}'
             ELSE COALESCE(s.followups_sent, '{}') END AS templates
    ) sent
    -- The one after the last they got.
    CROSS JOIN LATERAL (
      SELECT COALESCE(max(e.nth), 0)::integer AS steps
      FROM jsonb_array_elements(cfg.followup_steps) WITH ORDINALITY AS e(step, nth)
      WHERE e.step ->> 'template' = ANY (sent.templates)
    ) used
    CROSS JOIN LATERAL (
      SELECT cfg.followup_steps -> used.steps AS step,
             make_interval(hours => (cfg.followup_steps -> used.steps ->> 'hours')::integer) AS wait
    ) next
    -- The first thing we wrote after the last thing they did. A form is
    -- recorded after the automations it starts, so the welcome comes first.
    CROSS JOIN LATERAL (
      SELECT min(m.created_at) AS since
      FROM messages m
      WHERE m.conversation_id = c.id AND m.sender_type <> 'customer' AND m.status <> 'failed'
        AND m.created_at > GREATEST(c.last_inbound_at, form.at - interval '5 minutes')
    ) silence
    WHERE cfg.account_id = p_account_id
      AND cfg.is_active AND cfg.auto_reply_enabled AND cfg.auto_reply_mode = 'qualify'
      AND next.step IS NOT NULL
      AND (form.at IS NOT NULL OR s.answered_inbound > 0)
      AND NOT c.ai_autoreply_disabled AND c.assigned_agent_id IS NULL AND c.status <> 'closed'
      AND ct.opted_out_at IS NULL
      AND (s.next_followup_at IS NULL OR s.next_followup_at <= now())
      AND c.last_message_at < now() - interval '12 hours'
      -- At most two days late: switched on today, it does not write to
      -- everybody who has been silent for months.
      AND c.last_message_at > now() - next.wait - interval '2 days'
      AND silence.since + next.wait BETWEEN now() - interval '2 days' AND now()
      -- A person wrote to them. With the agent on, that alone pauses it; this
      -- is for the chats people were answering before.
      AND NOT EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type = 'agent' AND m.sender_id IS NOT NULL
          AND m.content_type <> 'template' AND m.status <> 'failed' AND m.created_at >= silence.since
      )
      -- Whoever wrote last, a call says more than the chat.
      AND NOT EXISTS (
        SELECT 1 FROM appointments a
        WHERE a.contact_id = c.contact_id AND a.status <> 'cancelled'
          AND a.starts_at > GREATEST(c.last_inbound_at, form.at - interval '5 minutes')
      )
      AND NOT EXISTS (
        SELECT 1 FROM deals d
        WHERE d.contact_id = c.contact_id AND d.account_id = c.account_id AND d.closed_at > silence.since
      )
      AND NOT EXISTS (
        SELECT 1 FROM flow_runs r
        WHERE r.contact_id = c.contact_id AND r.account_id = c.account_id AND r.status = 'active'
      )
      AND EXISTS (
        SELECT 1 FROM message_templates t
        WHERE t.account_id = c.account_id AND t.name = next.step ->> 'template'
          AND t.language = next.step ->> 'language' AND t.status = 'APPROVED'
      )
    ORDER BY c.last_message_at
    LIMIT 1
    FOR NO KEY UPDATE OF c SKIP LOCKED
  ),
  claimed AS (
    INSERT INTO ai_lead_states AS s (conversation_id, account_id, followups_sent, next_followup_at)
    SELECT due.id, p_account_id, due.templates || (due.step ->> 'template'), now() + interval '12 hours'
    FROM due
    ON CONFLICT (conversation_id) DO UPDATE
      SET followups_sent = EXCLUDED.followups_sent,
          next_followup_at = EXCLUDED.next_followup_at,
          updated_at = now()
      -- Claimed by another run since our snapshot.
      WHERE s.next_followup_at IS NULL OR s.next_followup_at <= now()
    RETURNING s.conversation_id
  )
  SELECT due.id, due.contact_id, due.step, due.templates
  FROM due JOIN claimed ON claimed.conversation_id = due.id;
$$;
