import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { getT, type Translate } from '@/lib/i18n/translate'

/** Longest the quoted customer message runs before we ellipsize it —
 *  keeps the internal note to a glanceable one-liner. */
const MAX_QUOTE_LEN = 160

/**
 * Build the short internal note the auto-reply bot leaves on a
 * conversation when it hands off to a human. Deterministic — composed
 * from context we already have (no extra LLM call / token spend), so it
 * can't fail or add latency to the handoff.
 *
 * Reads as, e.g.:
 *   "🤖 AI agent handed off after 2 replies. Last customer message:
 *    “can I speak to a manager about my refund?”"
 *
 * `replyCount` is the bot's auto-reply tally for the thread (0 when it
 * bailed on the very first inbound without answering).
 */
export function buildHandoffSummary(args: {
  messages: ChatMessage[]
  replyCount: number
}, t: Translate = getT('Handoff')): string {
  const { messages, replyCount } = args

  const lastCustomer = [...messages]
    .reverse()
    .find((m) => m.role === 'user' && m.content.trim())

  const base = t('summary', { count: replyCount })

  if (!lastCustomer) return base

  const quote = truncate(lastCustomer.content.trim(), MAX_QUOTE_LEN)
  return base + t('lastMessage', { message: quote })
}

function truncate(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ')
  if (collapsed.length <= max) return collapsed
  return `${collapsed.slice(0, max - 1).trimEnd()}…`
}

/**
 * Stop the bot on a conversation and pass it to a person: pause it (sticky
 * until re-enabled), leave the note for whoever picks it up, and assign the
 * configured handoff agent. Null leaves it in the shared queue. Assigning
 * fires the `on_conversation_assigned` trigger, which notifies the agent.
 */
export async function handOffConversation(
  db: SupabaseClient,
  args: { conversationId: string; summary: string; agentId: string | null },
): Promise<void> {
  const { conversationId, summary, agentId } = args
  const paused = await db
    .from('conversations')
    .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
    .eq('id', conversationId)
  // Tried even if that failed: an assignment alone keeps the bot out too.
  // Only while the thread isn't already owned — never stomp an existing
  // human assignment.
  const assigned = agentId
    ? await db
        .from('conversations')
        .update({ assigned_agent_id: agentId })
        .eq('id', conversationId)
        .is('assigned_agent_id', null)
    : null
  const error = paused.error ?? assigned?.error
  if (error) throw error
}
