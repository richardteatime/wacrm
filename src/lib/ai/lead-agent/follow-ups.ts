import type { SupabaseClient } from '@supabase/supabase-js';
import { OptedOutError } from '@/lib/whatsapp/opt-out';
import {
  isWithinHours,
  loadSendingRules,
  NotYetError,
} from '@/lib/whatsapp/sending-rules';
import { supabaseAdmin } from '../admin-client';
import type { FollowUpStep } from './follow-up-steps';
import { LeadSendError, sendLeadTemplate } from './send';

// Templates for leads who stopped answering. Who is due, and what stops
// them, is decided in the database (migration 081).

/** It expires two days after it was due, so this is about fifty tries. */
const RETRY_DELAY_MS = 60 * 60_000;

interface DueFollowUp {
  conversation_id: string;
  contact_id: string;
  step: FollowUpStep;
  /** Templates they had got already. */
  sent_before: string[];
}

/**
 * Send what is due, for every account whose hours are open. Returns how many
 * follow-ups were dealt with. Overlapping calls are safe: each one is handed
 * out once.
 */
export async function sendDueFollowUps(budgetMs: number): Promise<number> {
  const db = supabaseAdmin();
  const deadline = Date.now() + budgetMs;
  const { data, error } = await db
    .from('ai_configs')
    .select('account_id')
    .eq('is_active', true)
    .eq('auto_reply_enabled', true)
    .eq('auto_reply_mode', 'qualify')
    .neq('followup_steps', '[]');
  if (error) throw error;

  let done = 0;
  for (const { account_id: accountId } of data ?? []) {
    try {
      const rules = await loadSendingRules(db, accountId);
      if (!isWithinHours(rules, new Date())) continue;
      while (Date.now() < deadline && (await sendNext(db, accountId))) done++;
    } catch (err) {
      // One account's trouble is not the others'.
      console.error('[lead agent] follow-ups failed:', accountId, err);
    }
  }
  return done;
}

/** False when nobody else is due, or when sending has to wait. */
async function sendNext(
  db: SupabaseClient,
  accountId: string
): Promise<boolean> {
  const { data, error } = await db.rpc('claim_ai_followup', {
    p_account_id: accountId,
  });
  if (error) throw error;
  const [due] = (data ?? []) as DueFollowUp[];
  if (!due) return false;

  try {
    await sendLeadTemplate(db, {
      ...due.step,
      accountId,
      conversationId: due.conversation_id,
      contactId: due.contact_id,
    });
    return true;
  } catch (err) {
    if (err instanceof OptedOutError) return true;
    const notYet = err instanceof NotYetError ? err.until : null;
    if (!notYet) {
      console.error('[lead agent] follow-up failed:', due.conversation_id, err);
    }
    // It may have left: not again.
    const isUncertain =
      err instanceof LeadSendError && err.failure === 'uncertain';
    if (isUncertain) return true;

    // Surely not sent. What is wrong (an expired token, a template that
    // changed) would stop the next ones too: this one is given back, and
    // the others are not even tried until the next run.
    const until = notYet ?? new Date(Date.now() + RETRY_DELAY_MS);
    const { error: giveBackErr } = await db
      .from('ai_lead_states')
      .update({
        followups_sent: due.sent_before,
        next_followup_at: until.toISOString(),
      })
      .eq('conversation_id', due.conversation_id);
    if (giveBackErr) throw giveBackErr;
    return false;
  }
}
