import type { SupabaseClient } from '@supabase/supabase-js';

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
    const { data: config, error: configErr } = await db
      .from('ai_configs')
      .select('is_active, auto_reply_enabled, auto_reply_mode')
      .eq('account_id', accountId)
      .maybeSingle();
    if (configErr) throw configErr;
    // Switched off, there is nothing to leave: pausing every chat people
    // answer meanwhile would keep it silent there once it is back on.
    if (!config?.is_active || !config.auto_reply_enabled) return;
    if (config.auto_reply_mode !== 'qualify') return;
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
