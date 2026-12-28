import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  generateReply: vi.fn(),
  decideLeadTurn: vi.fn(),
  loadLeadCalendar: vi.fn(),
}))
vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({ supabase: {}, accountId: 'acc-1', userId: 'user-1' }),
  toErrorResponse: () => new Response(null, { status: 500 }),
}))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('@/lib/ai/knowledge', () => ({ retrieveKnowledge: async () => [] }))
vi.mock('@/lib/ai/generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/ai/lead-agent/context', () => ({
  loadLeadKnowledge: async () => ({ excerpts: [], documents: [] }),
}))
vi.mock('@/lib/ai/lead-agent/calendar', () => ({ loadLeadCalendar: h.loadLeadCalendar }))
vi.mock('@/lib/ai/lead-agent/turn', () => ({ decideLeadTurn: h.decideLeadTurn }))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

/** A chat of `n` messages that starts and ends on the customer. */
const chat = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `m${i}`,
  }))
const post = async (messages: unknown) => {
  const res = await POST(
    new Request('http://t/api/ai/playground', {
      method: 'POST',
      body: JSON.stringify({ messages }),
    }),
  )
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.loadAiConfig.mockReset().mockResolvedValue({ systemPrompt: 'Acme' })
  h.generateReply.mockReset().mockResolvedValue({ text: 'Hi', handoff: true })
  h.decideLeadTurn.mockReset().mockResolvedValue({
    messages: [{ text: 'bello!' }, { text: 'hai già un sito?' }],
    outcome: 'continue',
    handoff_reason: '',
    summary: 'Vuole un sito.',
    profile: {},
    call: null,
  })
  h.loadLeadCalendar.mockReset().mockResolvedValue(null)
})

describe('POST /api/ai/playground', () => {
  it('answers like the plain bot by default', async () => {
    await expect(post(chat(41))).resolves.toEqual({
      status: 200,
      body: { messages: [{ text: 'Hi' }], handoff: true },
    })
    expect(h.generateReply.mock.calls[0][0].messages).toHaveLength(20)
    expect(h.decideLeadTurn).not.toHaveBeenCalled()
  })

  it('answers like the lead agent in qualify mode, and shows what it made of the lead', async () => {
    h.loadAiConfig.mockResolvedValue({ leadAgent: { criteria: null, qualifiedStageId: null } })
    await expect(post(chat(41))).resolves.toEqual({
      status: 200,
      body: {
        messages: [{ text: 'bello!' }, { text: 'hai già un sito?' }],
        handoff: false,
        lead: { outcome: 'continue', reason: '', summary: 'Vuole un sito.', call: null },
      },
    })
    const turn = h.decideLeadTurn.mock.calls[0][0]
    expect(turn.messages).toHaveLength(41)
    expect(turn.repliesSent).toBe(20)
  })

  it('counts as one reply the messages it wrote in a row', async () => {
    h.loadAiConfig.mockResolvedValue({ leadAgent: { criteria: null, qualifiedStageId: null } })
    const says = (role: string, ...texts: string[]) => texts.map((content) => ({ role, content }))
    await post([
      ...says('assistant', 'ciao!', 'come posso aiutarti?'),
      ...says('user', 'vorrei un sito', 'per un bar'),
      ...says('assistant', 'bello!', 'ne hai già uno?', 'https://acme.it'),
      ...says('user', 'no'),
    ])
    expect(h.decideLeadTurn.mock.calls[0][0].repliesSent).toBe(2)
  })

  it('offers real times, but books nothing', async () => {
    const calendar = { timeZone: 'Europe/Rome' }
    h.loadAiConfig.mockResolvedValue({ leadAgent: { criteria: null, qualifiedStageId: null } })
    h.loadLeadCalendar.mockResolvedValue(calendar)
    h.decideLeadTurn.mockResolvedValue({ outcome: 'qualified', call: '2026-12-29T11:30:00.000Z' })
    const { body } = await post(chat(1))
    expect(body.lead.call).toBe('Tue, Dec 29, 12:30 PM')
    const turn = h.decideLeadTurn.mock.calls[0][0]
    expect(turn.calendar).toBe(calendar)
    await expect(turn.book()).resolves.toEqual({ status: 'booked' })
  })

  it('needs at least one message', async () => {
    expect((await post([])).status).toBe(400)
  })
})
