import type { SupabaseClient } from '@supabase/supabase-js';

/** How the AI answers this account's chats. Null when it does not. */
export async function autoReplyMode(
  db: SupabaseClient,
  accountId: string
): Promise<'answer' | 'qualify' | null> {
  const { data, error } = await db
    .from('ai_configs')
    .select('is_active, auto_reply_enabled, auto_reply_mode')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.is_active || !data.auto_reply_enabled) return null;
  return data.auto_reply_mode;
}

/** Is the lead agent the one that does? */
export async function leadAgentRuns(
  db: SupabaseClient,
  accountId: string
): Promise<boolean> {
  return (await autoReplyMode(db, accountId)) === 'qualify';
}

/**
 * A person wrote to the lead: the agent leaves the conversation until it is
 * resumed from the inbox. In `answer` mode nothing changes, there people
 * take over with the inbox button. Best effort: the message is already out.
 */
export async function stopLeadAgent(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string }
): Promise<void> {
  const { accountId, conversationId } = args;
  try {
    // Switched off, there is nothing to leave: pausing every chat people
    // answer meanwhile would keep it silent there once it is back on.
    if (!(await leadAgentRuns(db, accountId))) return;
    const { error } = await db
      .from('conversations')
      .update({ ai_autoreply_disabled: true })
      .eq('id', conversationId)
      .eq('account_id', accountId);
    if (error) throw error;
  } catch (err) {
    console.error('[lead agent] not paused after a person wrote:', err);
  }
}

/**
 * They have an offer, or are a client: past what the agent is for. It stays
 * out of the chat even if it is off now and switched on later, until somebody
 * resumes it from the inbox. Best effort, like the above.
 */
export async function retireLeadAgent(
  db: SupabaseClient,
  args: { accountId: string; contactId: string }
): Promise<void> {
  const { error } = await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true })
    .eq('contact_id', args.contactId)
    .eq('account_id', args.accountId);
  if (error) console.error('[lead agent] still in the chat:', error);
}
