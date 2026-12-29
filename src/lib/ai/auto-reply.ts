import { after } from 'next/server'
import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary, handOffConversation } from './handoff'
import {
  enqueueLeadTurn,
  LEAD_TURN_DEBOUNCE_MS,
  runDueLeadTurns,
} from './lead-agent/queue'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { SEND_STEPS } from '@/lib/automations/send-steps'
import type { AutomationLogStepResult } from '@/types'
import {
  notifyAiStopped,
  notifyNoAnswer,
} from '@/lib/notifications/sending-alerts'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** `tap` is a button or list reply; `other` carries no text at all
   *  (media without a caption, a message Meta could not hand over).
   *  `answer` mode only handles `text`, the default. */
  kind?: 'text' | 'tap' | 'other'
  /** What it says, for the alert when nobody is going to answer it. */
  text?: string
  /** The time of the message in the chat, ISO. */
  receivedAt: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * In `qualify` mode the reply is not written here: a turn is queued for the
 * lead agent (see `lead-agent/queue.ts`) and run a few seconds later.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - an automation has already answered this message
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *     — in both of these people are told that somebody is waiting
 *   - the per-conversation reply cap is reached (in `qualify` mode the
 *     agent closes the conversation itself instead of going silent)
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    kind = 'text',
    text: inboundText = '',
  } = args

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(accountId)
    if (!config || !config.autoReplyEnabled) return
    if (!config.leadAgent && kind !== 'text') return

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed, and has run the
    // automations for this one. That one of them is active says little: a
    // keyword may not match, an "out of office" stays quiet during the day.
    // So we stand down only when one has answered this very message.
    if (await isAnswered(db, args)) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    // A human owns this thread, or we were handed off / turned off here.
    if (conv.assigned_agent_id || conv.ai_autoreply_disabled) {
      const chat = { accountId, conversationId, contactId }
      await notifyNoAnswer(db, { ...chat, text: inboundText })
      return
    }

    if (config.leadAgent) {
      await enqueueLeadTurn(db, { accountId, conversationId })
      // Not awaited: the caller still has the public webhook to deliver.
      // If the process dies meanwhile, `/api/ai/cron` runs the turn.
      after(async () => {
        await new Promise((resolve) => setTimeout(resolve, LEAD_TURN_DEBOUNCE_MS))
        await runDueLeadTurns({ conversationId }).catch((err) =>
          console.error('[lead agent] turns not run:', err),
        )
      })
      return
    }

    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (conv.ai_reply_count >= config.autoReplyMaxPerConversation) return

    const messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    if (inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      latestUserMessage(messages),
    )

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })

    const { text, handoff, usage } = await generateReply({
      config,
      systemPrompt,
      messages,
    })

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    if (handoff || !text) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human, with a short internal note so
      // whoever picks it up has context.
      await handOffConversation(db, {
        conversationId,
        summary: buildHandoffSummary({
          messages,
          replyCount: conv.ai_reply_count ?? 0,
        }),
        agentId: config.handoffAgentId,
      })
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) return

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
    await notifyAiStopped(supabaseAdmin(), accountId, err)
  }
}

/** They react to what a message says. The others, like a welcome at the first
 *  one, do not answer it. */
const ANSWERING_TRIGGERS = [
  'new_message_received',
  'keyword_match',
  'interactive_reply',
]

/** Has an automation answered this message? */
async function isAnswered(
  db: ReturnType<typeof supabaseAdmin>,
  { contactId, receivedAt }: DispatchArgs,
): Promise<boolean> {
  const { data, error } = await db
    .from('automation_logs')
    .select('steps_executed')
    .eq('contact_id', contactId)
    .in('trigger_event', ANSWERING_TRIGGERS)
    .gte('created_at', receivedAt)
  if (error) throw error
  const steps = data.flatMap(
    (run) => run.steps_executed as AutomationLogStepResult[],
  )
  return steps.some(
    (step) => SEND_STEPS.has(step.step_type) && step.status === 'success',
  )
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}
