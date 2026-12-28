import type { SupabaseClient } from '@supabase/supabase-js';
import { sendPushToUsers } from '@/lib/push/send';
import { leadAlertUserIds } from './lead-received';

// Alerts about messages that did not go out. Best effort: whatever they are
// about has already been decided, and must not fail because of them.

export const WROTE_AGAIN_TITLE = 'Wrote again after asking to stop';
export const DAILY_LIMIT_TITLE = 'Daily limit of automatic messages reached';

/**
 * A contact who had asked us to stop has written again. No bot will answer:
 * tell whoever has the chat, or owners and admins. Once per request, however
 * many messages follow.
 */
export async function notifyWroteAgain(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    contactId: string;
    /** When they asked us to stop. */
    since: string;
  }
): Promise<void> {
  const { accountId, conversationId, contactId, since } = args;
  try {
    const { data: told, error: toldErr } = await db
      .from('notifications')
      .select('id')
      .eq('conversation_id', conversationId)
      .eq('type', 'opted_out_wrote_again')
      .gte('created_at', since)
      .limit(1);
    if (toldErr) throw toldErr;
    if ((told ?? []).length > 0) return;

    const [conversation, contact] = await Promise.all([
      db
        .from('conversations')
        .select('assigned_agent_id')
        .eq('id', conversationId)
        .maybeSingle(),
      db.from('contacts').select('name').eq('id', contactId).maybeSingle(),
    ]);
    const assignee = conversation.data?.assigned_agent_id as string | null;
    const userIds = assignee
      ? [assignee]
      : await leadAlertUserIds(db, accountId);
    if (userIds.length === 0) return;
    const { error } = await db.from('notifications').insert(
      userIds.map((userId) => ({
        account_id: accountId,
        user_id: userId,
        type: 'opted_out_wrote_again',
        conversation_id: conversationId,
        contact_id: contactId,
        title: WROTE_AGAIN_TITLE,
        body: contact.data?.name || null,
      }))
    );
    if (error) throw error;
    await sendPushToUsers({
      accountId,
      userIds,
      kind: 'opted_out_wrote_again',
    });
  } catch (err) {
    console.error('[sending alerts] wrote again:', err);
  }
}

/** Once a day, to owners and admins. `day` is the account's own date. */
export async function notifyDailyLimit(
  db: SupabaseClient,
  accountId: string,
  day: string
): Promise<void> {
  try {
    const { data: first, error: firstErr } = await db
      .from('accounts')
      .update({ cap_alerted_on: day })
      .eq('id', accountId)
      .or(`cap_alerted_on.is.null,cap_alerted_on.neq.${day}`)
      .select('id');
    if (firstErr) throw firstErr;
    if ((first ?? []).length === 0) return;

    const userIds = await leadAlertUserIds(db, accountId);
    if (userIds.length === 0) return;
    const { error } = await db.from('notifications').insert(
      userIds.map((userId) => ({
        account_id: accountId,
        user_id: userId,
        type: 'daily_limit_reached',
        title: DAILY_LIMIT_TITLE,
      }))
    );
    if (error) throw error;
    await sendPushToUsers({ accountId, userIds, kind: 'daily_limit_reached' });
  } catch (err) {
    console.error('[sending alerts] daily limit:', err);
  }
}
