import type { SupabaseClient } from '@supabase/supabase-js';
import { sendPushToUsers, type PushKind } from '@/lib/push/send';
import { leadAlertUserIds } from './lead-received';

/**
 * Tell whoever has the chat with a contact, or owners and admins when it is
 * nobody's. Best effort: what it is about has already happened, and must not
 * fail because of this.
 */
export async function alertAboutContact(
  db: SupabaseClient,
  alert: {
    accountId: string;
    contactId: string;
    type: PushKind;
    title: string;
    /** Shown after the contact's name. */
    detail?: string;
  }
): Promise<void> {
  const { accountId, contactId, type, title, detail } = alert;
  try {
    const [conversation, contact] = await Promise.all([
      db
        .from('conversations')
        .select('id, assigned_agent_id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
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
        type,
        conversation_id: conversation.data?.id ?? null,
        contact_id: contactId,
        title,
        body: [contact.data?.name, detail].filter(Boolean).join(' · ') || null,
      }))
    );
    if (error) throw error;
    await sendPushToUsers({ accountId, userIds, kind: type });
  } catch (err) {
    console.error('[contact alert]', type, err);
  }
}
