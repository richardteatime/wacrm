import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  generateReply: vi.fn(),
  decideLeadTurn: vi.fn(),
  decideNudge: vi.fn(),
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
vi.mock('@/lib/ai/lead-agent/turn', () => ({
  decideLeadTurn: h.decideLeadTurn,
  decideNudge: h.decideNudge,
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

/** A chat of `n` messages that starts and ends on the customer. */
const chat = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `m${i}`,
  }))
const post = async (messages: unknown, nudge?: number) => {
  const res = await POST(
    new Request('http://t/api/ai/playground', {
      method: 'POST',
      body: JSON.stringify({ messages, nudge }),
    }),
  )
  return { status: res.status, body: await res.json() }
}
const qualifying = (nudgeHours: number[] = []) => ({ leadAgent: { nudgeHours } })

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
  h.decideNudge.mockReset()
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
    h.loadAiConfig.mockResolvedValue(qualifying())
    await expect(post(chat(41))).resolves.toEqual({
      status: 200,
      body: {
        messages: [{ text: 'bello!' }, { text: 'hai già un sito?' }],
        handoff: false,
        lead: { outcome: 'continue', reason: '', summary: 'Vuole un sito.', call: null },
        nudge: null,
      },
    })
    const turn = h.decideLeadTurn.mock.calls[0][0]
    expect(turn.messages).toHaveLength(41)
    expect(turn.repliesSent).toBe(20)
  })

  it('lets the hours go by, and shows what it would write first', async () => {
    h.loadAiConfig.mockResolvedValue(qualifying([3, 20]))
    h.decideNudge.mockResolvedValueOnce([{ text: 'ho ripensato al bar' }]).mockResolvedValue([])
    const quiet = chat(4)
    expect((await post(chat(3))).body.nudge).toEqual({ nth: 1, hours: 3 })
    expect((await post(quiet, 1)).body).toEqual({
      messages: [{ text: 'ho ripensato al bar' }],
      nudge: { nth: 2, hours: 20 },
    })
    expect((await post(quiet, 2)).body).toEqual({ messages: [], nudge: null })
    expect(h.decideNudge.mock.calls.map(([, silence]) => silence)).toEqual([
      { nth: 1, hours: 3 },
      { nth: 2, hours: 20 },
    ])
    expect(h.decideLeadTurn).toHaveBeenCalledTimes(1)
  })

  it('writes first to nobody it is done with', async () => {
    h.loadAiConfig.mockResolvedValue(qualifying([3]))
    h.decideLeadTurn.mockResolvedValue({ messages: [], outcome: 'qualified', call: null })
    expect((await post(chat(3))).body.nudge).toBeNull()
  })

  it('counts as one reply the messages it wrote in a row', async () => {
    h.loadAiConfig.mockResolvedValue(qualifying())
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
    h.loadAiConfig.mockResolvedValue(qualifying())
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
