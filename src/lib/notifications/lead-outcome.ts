import type { SupabaseClient } from '@supabase/supabase-js';

import { sendPushToUsers } from '@/lib/push/send';
import { leadAlertUserIds } from './lead-received';

export type LeadAlert = 'lead_qualified' | 'lead_needs_human';

export const LEAD_ALERT_TITLE: Record<LeadAlert, string> = {
  lead_qualified: 'Qualified lead',
  lead_needs_human: 'A lead needs a person',
};

/**
 * Tell someone that the AI passed a lead on. With an agent assigned, the
 * `on_conversation_assigned` trigger already wrote the in-app row, so only
 * the push is left; otherwise owners and admins get both.
 *
 * Throws when the alert could not be written, so that the caller tries
 * again: without it nobody knows about the lead. The push is best effort.
 */
export async function notifyLeadOutcome(
  db: SupabaseClient,
  lead: {
    accountId: string;
    conversationId: string;
    contactId: string;
    alert: LeadAlert;
  }
): Promise<void> {
  const { accountId, conversationId, contactId, alert } = lead;
  const [conversation, contact] = await Promise.all([
    db
      .from('conversations')
      .select('assigned_agent_id')
      .eq('id', conversationId)
      .maybeSingle(),
    db.from('contacts').select('name').eq('id', contactId).maybeSingle(),
  ]);
  if (conversation.error) throw conversation.error;
  if (contact.error) throw contact.error;
  const assignee = conversation.data?.assigned_agent_id as string | null;
  const userIds = assignee ? [assignee] : await leadAlertUserIds(db, accountId);

  if (!assignee && userIds.length > 0) {
    const { error } = await db.from('notifications').insert(
      userIds.map((userId) => ({
        account_id: accountId,
        user_id: userId,
        type: alert,
        conversation_id: conversationId,
        contact_id: contactId,
        title: LEAD_ALERT_TITLE[alert],
        body: contact.data?.name || null,
      }))
    );
    if (error) throw error;
  }

  try {
    await sendPushToUsers({ accountId, userIds, kind: alert });
  } catch {
    console.error('[lead_outcome_push_failed]', { alert });
  }
}
