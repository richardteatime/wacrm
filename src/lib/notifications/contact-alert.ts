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
    /** Null for a client who is no longer among the contacts. */
    contactId: string | null;
    client?: { id: string; name: string };
    type: PushKind;
    title: string;
    /** Shown after the contact's name. */
    detail?: string;
    /** Users who know already. */
    except?: string[];
  }
): Promise<void> {
  const { accountId, contactId, client, type, title, detail } = alert;
  const { except = [] } = alert;
  try {
    const chat = contactId && (await loadChat(db, accountId, contactId));
    const assignee = chat ? chat.assigneeId : null;
    const recipients = assignee
      ? [assignee]
      : await leadAlertUserIds(db, accountId);
    const userIds = recipients.filter((id) => !except.includes(id));
    if (userIds.length === 0) return;
    const { error } = await db.from('notifications').insert(
      userIds.map((userId) => ({
        account_id: accountId,
        user_id: userId,
        type,
        conversation_id: chat ? chat.id : null,
        contact_id: contactId,
        ...(client && { client_id: client.id }),
        title,
        body:
          [client?.name ?? (chat ? chat.name : null), detail]
            .filter(Boolean)
            .join(' · ') || null,
      }))
    );
    if (error) throw error;
    await sendPushToUsers({ accountId, userIds, kind: type });
  } catch (err) {
    console.error('[contact alert]', type, err);
  }
}

async function loadChat(
  db: SupabaseClient,
  accountId: string,
  contactId: string
) {
  const [conversation, contact] = await Promise.all([
    db
      .from('conversations')
      .select('id, assigned_agent_id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .maybeSingle(),
    db.from('contacts').select('name').eq('id', contactId).maybeSingle(),
  ]);
  return {
    id: (conversation.data?.id ?? null) as string | null,
    assigneeId: (conversation.data?.assigned_agent_id ?? null) as string | null,
    name: (contact.data?.name ?? null) as string | null,
  };
}
