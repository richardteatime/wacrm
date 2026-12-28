import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, it, expect } from 'vitest'
import { buildHandoffSummary, handOffConversation } from './handoff'

describe('buildHandoffSummary', () => {
  it('notes the reply count and quotes the last customer message', () => {
    const summary = buildHandoffSummary({
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello! How can I help?' },
        { role: 'user', content: 'I want a refund' },
      ],
      replyCount: 2,
    })
    expect(summary).toBe(
      '🤖 AI agent handed off after 2 replies. Last customer message: “I want a refund”',
    )
  })

  it('uses the singular "reply" for a count of one', () => {
    const summary = buildHandoffSummary({
      messages: [{ role: 'user', content: 'help' }],
      replyCount: 1,
    })
    expect(summary).toContain('after 1 reply.')
  })

  it('says "without replying" when the bot bailed on the first inbound', () => {
    const summary = buildHandoffSummary({
      messages: [{ role: 'user', content: 'agent please' }],
      replyCount: 0,
    })
    expect(summary).toContain('handed off without replying.')
    expect(summary).toContain('“agent please”')
  })

  it('picks the most recent customer turn, ignoring assistant turns', () => {
    const summary = buildHandoffSummary({
      messages: [
        { role: 'user', content: 'first' },
        { role: 'user', content: 'second' },
        { role: 'assistant', content: 'a reply' },
      ],
      replyCount: 1,
    })
    expect(summary).toContain('“second”')
  })

  it('collapses whitespace and truncates a long message', () => {
    const long = 'x'.repeat(300)
    const summary = buildHandoffSummary({
      messages: [{ role: 'user', content: long }],
      replyCount: 0,
    })
    expect(summary).toContain('…')
    // 160-char cap on the quote; the whole note stays well under 250.
    expect(summary.length).toBeLessThan(250)
  })

  it('degrades gracefully when there is no customer message', () => {
    const summary = buildHandoffSummary({
      messages: [{ role: 'assistant', content: 'greeting' }],
      replyCount: 0,
    })
    expect(summary).toBe('🤖 AI agent handed off without replying.')
  })
})

describe('handOffConversation', () => {
  /** Runs it with the write of one column failing; returns what it wrote. */
  async function handOff(failing: string | null, agentId: string | null = 'sara') {
    const written: string[] = []
    const db = {
      from: () => ({
        update: (values: Record<string, unknown>) => {
          written.push(...Object.keys(values))
          const chain = {
            eq: () => chain,
            is: () => chain,
            then: (resolve: (r: unknown) => unknown) =>
              resolve({ error: failing && failing in values ? new Error(failing) : null }),
          }
          return chain
        },
      }),
    } as unknown as SupabaseClient
    const done = handOffConversation(db, { conversationId: 'c', summary: 's', agentId })
    const error = await done.then(() => null, (err: Error) => err.message)
    return { written, error }
  }

  it('pauses the bot with a note, then assigns the agent', async () => {
    expect(await handOff(null)).toEqual({
      written: ['ai_autoreply_disabled', 'ai_handoff_summary', 'assigned_agent_id'],
      error: null,
    })
  })

  it('assigns nobody when no agent is configured', async () => {
    expect((await handOff(null, null)).written).not.toContain('assigned_agent_id')
  })

  it.each(['ai_autoreply_disabled', 'assigned_agent_id'])(
    'tries both writes and reports it when %s cannot be saved',
    async (column) => {
      const { written, error } = await handOff(column)
      expect(written).toContain('assigned_agent_id')
      expect(error).toBe(column)
    },
  )
})
