import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  queueLostTurns,
  runDueLeadTurns,
  nudgeSilentLeads,
  sendDueFollowUps,
  recoverVoiceNotes,
  remindAboutClients,
} = vi.hoisted(() => ({
  queueLostTurns: vi.fn(),
  runDueLeadTurns: vi.fn(),
  nudgeSilentLeads: vi.fn(),
  sendDueFollowUps: vi.fn(),
  recoverVoiceNotes: vi.fn(),
  remindAboutClients: vi.fn(),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => 'db' }))
vi.mock('@/lib/whatsapp/voice-note', () => ({ recoverVoiceNotes }))
vi.mock('@/lib/ai/lead-agent/queue', () => ({ queueLostTurns, runDueLeadTurns }))
vi.mock('@/lib/sales/alerts', () => ({ remindAboutClients }))
vi.mock('@/lib/ai/lead-agent/follow-ups', () => ({ nudgeSilentLeads, sendDueFollowUps }))

import { GET, maxDuration } from './route'

const call = (secret?: string) =>
  GET(
    new Request('http://t/api/ai/cron', {
      headers: secret ? { 'x-cron-secret': secret } : {},
    }),
  )

beforeEach(() => {
  queueLostTurns.mockReset().mockResolvedValue(undefined)
  runDueLeadTurns.mockReset().mockResolvedValue(2)
  nudgeSilentLeads.mockReset().mockResolvedValue(3)
  sendDueFollowUps.mockReset().mockResolvedValue(1)
  recoverVoiceNotes.mockReset().mockResolvedValue(0)
  remindAboutClients.mockReset().mockResolvedValue(4)
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'segreto')
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /api/ai/cron', () => {
  it('answers who is waiting, then writes to who is not', async () => {
    const res = await call('segreto')
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({
      processed: 2,
      nudges: 3,
      follow_ups: 1,
      reminders: 4,
    })
    expect(queueLostTurns).toHaveBeenCalledBefore(runDueLeadTurns)
    expect(runDueLeadTurns).toHaveBeenCalledBefore(nudgeSilentLeads)
    expect(recoverVoiceNotes).toHaveBeenCalledWith('db')
    expect(remindAboutClients).toHaveBeenCalledWith('db')
  })

  it('stops starting things before the platform cuts it off', async () => {
    vi.useFakeTimers()
    runDueLeadTurns.mockImplementation(async () => vi.advanceTimersByTime(30_000))
    nudgeSilentLeads.mockImplementation(async () => vi.advanceTimersByTime(10_000))
    await call('segreto')
    vi.useRealTimers()
    const { budgetMs } = runDueLeadTurns.mock.calls[0][0]
    expect(budgetMs).toBeLessThan(maxDuration * 1000)
    // Each gets what the one before left.
    expect(nudgeSilentLeads).toHaveBeenCalledWith(budgetMs - 30_000)
    expect(sendDueFollowUps).toHaveBeenCalledWith(budgetMs - 40_000)
  })

  it.each([undefined, 'sbagliato', 'segret0'])('refuses the secret %s', async (secret) => {
    expect((await call(secret)).status).toBe(401)
    expect(runDueLeadTurns).not.toHaveBeenCalled()
    expect(nudgeSilentLeads).not.toHaveBeenCalled()
    expect(sendDueFollowUps).not.toHaveBeenCalled()
  })

  it('stays closed until a secret is configured', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '')
    expect((await call('')).status).toBe(503)
  })

  it('answers all the same when it cannot look for lost messages', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    queueLostTurns.mockRejectedValue(new Error('no such function'))
    expect((await call('segreto')).status).toBe(200)
    expect(runDueLeadTurns).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('reports a failed run, so the scheduler shows it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    runDueLeadTurns.mockRejectedValue(new Error('db'))
    expect((await call('segreto')).status).toBe(500)
    log.mockRestore()
  })
})
