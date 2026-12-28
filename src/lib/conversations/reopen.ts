import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Re-open a closed conversation because the customer wrote again
 * (issue #409).
 *
 * Inbound processing bumps `unread_count` but used to leave `status`
 * alone, so a thread an agent closed — or that a `close_conversation`
 * automation step closed — stayed `closed` while accumulating unread
 * customer messages. It read as resolved, and it dropped out of the
 * inbox's Open filter, so an agent working that filter never saw the
 * reply. (Automation dispatch is unaffected either way: it keys on
 * account + trigger + contact, never conversation status.)
 *
 * Call it once the message is stored. Lives here rather than inline in the
 * webhook so it can be tested without standing up the whole route, and so
 * any future inbound path gets the same behaviour for free.
 */
export async function reopenClosedConversation(
  db: SupabaseClient,
  conversationId: string,
): Promise<void> {
  const { error } = await db
    .from('conversations')
    .update({ status: 'open', updated_at: new Date().toISOString() })
    .eq('id', conversationId)
    // Decided on the row as it is now, not on the copy the webhook read
    // before downloading the message's media: the AI lead agent closes a
    // chat seconds after the lead's last word, right when one more message
    // may be on its way in.
    .eq('status', 'closed')

  if (error) {
    // Best-effort, same as the conversation update this follows: a failed
    // re-open must not abort inbound processing (and make Meta redeliver).
    console.error('Error re-opening conversation:', error)
  }
}
