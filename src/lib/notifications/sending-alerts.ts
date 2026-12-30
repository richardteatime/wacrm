import type { SupabaseClient } from '@supabase/supabase-js';
import { getT } from '@/lib/i18n/translate';
import { sendPushToUsers } from '@/lib/push/send';
import { MARKETING_REFUSED_CODE } from '@/lib/whatsapp/message-status';
import { alertAboutContact } from './contact-alert';
import { LEAD_ALERT_TITLE } from './lead-outcome';
import { leadAlertUserIds } from './lead-received';

// Alerts about messages that did not go out. Best effort: whatever they are
// about has already been decided, and must not fail because of them.

export const WROTE_AGAIN_TITLE = 'Wrote again after asking to stop';
export const NO_ANSWER_TITLE = 'Wrote again, and no bot will answer';
export const AI_STOPPED_TITLE = 'The AI provider refuses our key';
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

    await alertAboutContact(db, {
      accountId,
      contactId,
      type: 'opted_out_wrote_again',
      title: WROTE_AGAIN_TITLE,
    });
  } catch (err) {
    console.error('[sending alerts] wrote again:', err);
  }
}

/** Enough of a message to tell a question from a "thank you". */
const EXCERPT_CHARS = 90;

/** Whoever has one of these unread is about to open the chat anyway. */
const LEADS_TO_CHAT = [
  'lead_wrote_again',
  'lead_qualified',
  'lead_needs_human',
  'appointment_booked',
  'conversation_assigned',
];
/** Whoever has just written to them sees the answer come in. */
const STILL_THERE_MS = 15 * 60_000;

/** Who has an alert like that about this chat, and has not read it yet. */
async function yetToRead(
  db: SupabaseClient,
  conversationId: string,
  types: string[],
  since: string
): Promise<string[]> {
  const { data, error } = await db
    .from('notifications')
    .select('user_id')
    .eq('conversation_id', conversationId)
    .in('type', types)
    .is('read_at', null)
    .gte('created_at', since);
  if (error) throw error;
  return (data ?? []).map((row) => row.user_id as string);
}

/**
 * The AI answers this account's chats, but not this one any more, and they
 * have written again: tell whoever has it, or owners and admins. Not at every
 * message: again once they have read it, or once we have written back.
 */
export async function notifyNoAnswer(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    contactId: string;
    text: string;
  }
): Promise<void> {
  const { accountId, conversationId, contactId, text } = args;
  try {
    const { data: ours, error } = await db
      .from('messages')
      .select('created_at, sender_type')
      .eq('conversation_id', conversationId)
      .neq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const since = ours?.created_at ?? new Date(0).toISOString();
    if (
      ours?.sender_type === 'agent' &&
      Date.now() - Date.parse(since) < STILL_THERE_MS
    ) {
      return;
    }
    const words = text.replace(/\s+/g, ' ').trim();
    await alertAboutContact(db, {
      accountId,
      contactId,
      type: 'lead_wrote_again',
      title: NO_ANSWER_TITLE,
      detail:
        words.length > EXCERPT_CHARS
          ? `${words.slice(0, EXCERPT_CHARS).trimEnd()}…`
          : words,
      except: await yetToRead(db, conversationId, LEADS_TO_CHAT, since),
    });
  } catch (err) {
    console.error('[sending alerts] no answer:', err);
  }
}

const HOUR_MS = 3_600_000;

/**
 * WhatsApp takes a message and says that it bounced only later. Of these,
 * tell about the ones a bot wrote: nobody else is looking.
 */
export async function notifyNotDelivered(
  db: SupabaseClient,
  args: { accountId: string; messageIds: string[] }
): Promise<void> {
  const { accountId, messageIds } = args;
  if (messageIds.length === 0) return;
  try {
    const { data, error } = await db
      .from('messages')
      .select(
        'conversation_id, error_code, conversation:conversations(contact_id)'
      )
      .in('id', messageIds)
      .eq('sender_type', 'bot')
      .eq('status', 'failed');
    if (error) throw error;
    for (const { conversation_id, error_code, conversation } of data ?? []) {
      // They want no marketing: that is recorded, and there is nothing to do.
      if (error_code === MARKETING_REFUSED_CODE) continue;
      const chat = [conversation].flat()[0] as { contact_id: string } | null;
      if (!chat) continue;
      const type = 'lead_needs_human';
      const anHourAgo = new Date(Date.now() - HOUR_MS).toISOString();
      await alertAboutContact(db, {
        accountId,
        contactId: chat.contact_id,
        type,
        title: LEAD_ALERT_TITLE[type],
        detail: getT('Handoff')('notDelivered'),
        // One answer can be three messages.
        except: await yetToRead(db, conversation_id, [type], anHourAgo),
      });
    }
  } catch (err) {
    console.error('[sending alerts] not delivered:', err);
  }
}

/** What only the holder of the AI account can put right. */
const AI_ACCOUNT_ERRORS = ['invalid_key', 'out_of_credit'];
const AI_ALERT_EVERY_MS = 6 * HOUR_MS;

/**
 * The AI provider turns us away for good: without this, all the team would
 * see is one chat after another passed on to them.
 */
export async function notifyAiStopped(
  db: SupabaseClient,
  accountId: string,
  err: unknown
): Promise<void> {
  const code = (err as { code?: string } | null)?.code ?? '';
  if (!AI_ACCOUNT_ERRORS.includes(code)) return;
  try {
    const { data: told, error: toldErr } = await db
      .from('notifications')
      .select('id')
      .eq('account_id', accountId)
      .eq('type', 'ai_stopped')
      .gte('created_at', new Date(Date.now() - AI_ALERT_EVERY_MS).toISOString())
      .limit(1);
    if (toldErr) throw toldErr;
    if ((told ?? []).length > 0) return;
    await tellAdmins(db, accountId, 'ai_stopped', AI_STOPPED_TITLE);
  } catch (error) {
    console.error('[sending alerts] AI stopped:', error);
  }
}

async function tellAdmins(
  db: SupabaseClient,
  accountId: string,
  type: 'ai_stopped' | 'daily_limit_reached',
  title: string
): Promise<void> {
  const userIds = await leadAlertUserIds(db, accountId);
  if (userIds.length === 0) return;
  const { error } = await db.from('notifications').insert(
    userIds.map((userId) => ({
      account_id: accountId,
      user_id: userId,
      type,
      title,
    }))
  );
  if (error) throw error;
  await sendPushToUsers({ accountId, userIds, kind: type });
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

    await tellAdmins(db, accountId, 'daily_limit_reached', DAILY_LIMIT_TITLE);
  } catch (err) {
    console.error('[sending alerts] daily limit:', err);
  }
}
