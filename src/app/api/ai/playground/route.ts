import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { latestUserMessage } from '@/lib/ai/query'
import { loadLeadCalendar } from '@/lib/ai/lead-agent/calendar'
import { loadLeadKnowledge } from '@/lib/ai/lead-agent/context'
import { UNKNOWN_LEAD } from '@/lib/ai/lead-agent/prompt'
import { MAX_TRANSCRIPT_MESSAGES } from '@/lib/ai/lead-agent/transcript'
import { decideLeadTurn, decideNudge } from '@/lib/ai/lead-agent/turn'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import { callTime } from '@/lib/calendar/openings'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// Keep the tested transcript bounded, mirroring the live context window
// (the lead agent's is longer, see below).
const MAX_TURNS = 20

/**
 * POST /api/ai/playground  (agent+)
 *
 * Test-chat with the account's agent WITHOUT touching WhatsApp. Runs the
 * exact same path the auto-reply bot uses — knowledge-base retrieval +
 * `auto_reply` system prompt + the configured provider — so what you see
 * here is what a real customer would get. Reads the config even when the
 * master switch is off (requireActive:false) so you can try it before
 * going live. Stateless: the client sends the running transcript each turn.
 *
 * Answers with the `messages` the customer would get, in order; the client
 * sends them back the way `asRead` shows them. In `qualify` mode they come
 * with what the agent made of the lead, and with the `nudge` that is next:
 * asked again with its number, it answers with what the agent would write
 * first after that many hours of silence, if anything.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null
    if (!rawMessages) {
      return NextResponse.json({ error: t('ai.messagesRequired') }, { status: 400 })
    }

    const transcript: ChatMessage[] = rawMessages.filter(
      (m: unknown): m is ChatMessage =>
        !!m &&
        typeof m === 'object' &&
        ((m as ChatMessage).role === 'user' ||
          (m as ChatMessage).role === 'assistant') &&
        typeof (m as ChatMessage).content === 'string' &&
        (m as ChatMessage).content.trim().length > 0,
    )

    if (transcript.length === 0) {
      return NextResponse.json(
        { error: t('ai.sendMessageToTest') },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/playground] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: t('ai.noAgentConfigured'),
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    if (config.leadAgent) {
      const { nudgeHours } = config.leadAgent
      const nudgeAt = (nth: number) => {
        const hours = nudgeHours[nth - 1]
        return hours ? { nth, hours } : null
      }

      const messages = transcript.slice(-MAX_TRANSCRIPT_MESSAGES)
      const calendar = await loadLeadCalendar(supabase, accountId, null, new Date())
      const situation = {
        config,
        messages,
        lead: UNKNOWN_LEAD,
        knowledge: await loadLeadKnowledge(supabase, accountId, config, messages),
        profile: {},
        // A reply may take several messages.
        repliesSent: messages.filter(
          (m, i) => m.role === 'assistant' && messages[i - 1]?.role !== 'assistant',
        ).length,
        calendar,
      }

      const silence = nudgeAt(body.nudge)
      if (silence) {
        return NextResponse.json({
          messages: await decideNudge(situation, silence),
          nudge: nudgeAt(silence.nth + 1),
        })
      }

      const turn = await decideLeadTurn({
        ...situation,
        // The times are real, the call is not.
        book: async () => ({ status: 'booked' }),
      })
      return NextResponse.json({
        messages: turn.messages,
        handoff: false,
        lead: {
          outcome: turn.outcome,
          reason: turn.handoff_reason,
          summary: turn.summary,
          call: calendar && turn.call && callTime(turn.call, calendar.timeZone),
        },
        nudge: turn.outcome === 'continue' ? nudgeAt(1) : null,
      })
    }

    const messages = transcript.slice(-MAX_TURNS)
    const knowledge = await retrieveKnowledge(
      supabase,
      accountId,
      config,
      latestUserMessage(messages),
    )
    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })

    const { text, handoff } = await generateReply({ config, systemPrompt, messages })
    return NextResponse.json({ messages: text ? [{ text }] : [], handoff })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
