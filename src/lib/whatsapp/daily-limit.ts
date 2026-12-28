import type { SupabaseClient } from '@supabase/supabase-js';
import { zonedDayKey, zonedDayStart } from '@/lib/ai/usage-days';
import { getT } from '@/lib/i18n/translate';
import { notifyDailyLimit } from '@/lib/notifications/sending-alerts';
import { loadSendingRules, nextDayOpening, NotYetError } from './sending-rules';

/**
 * Throws `NotYetError` once automations and the agent have sent the day's
 * templates. Sends happening at the same instant may go slightly over: the
 * limit protects the number and the bill, it is not an accounting rule.
 */
export async function assertUnderDailyLimit(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date()
): Promise<void> {
  const rules = await loadSendingRules(db, accountId);
  if (rules.dailyTemplateCap === null) return;
  const today = zonedDayKey(now, rules.timeZone);
  const { count, error } = await db
    .from('messages')
    .select('id, conversations!inner(account_id)', {
      count: 'exact',
      head: true,
    })
    .eq('conversations.account_id', accountId)
    .eq('sender_type', 'bot')
    .eq('content_type', 'template')
    .gte('created_at', zonedDayStart(today, rules.timeZone).toISOString());
  if (error) throw error;
  if ((count ?? 0) < rules.dailyTemplateCap) return;
  await notifyDailyLimit(db, accountId, today);
  throw new NotYetError(
    getT('LibErrors')('send.dailyLimit'),
    nextDayOpening(rules, now)
  );
}
