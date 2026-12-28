import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runDueLeadTurns, sendDueFollowUps, recoverVoiceNotes } = vi.hoisted(() => ({
  runDueLeadTurns: vi.fn(),
  sendDueFollowUps: vi.fn(),
  recoverVoiceNotes: vi.fn(),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => 'db' }))
vi.mock('@/lib/whatsapp/voice-note', () => ({ recoverVoiceNotes }))
vi.mock('@/lib/ai/lead-agent/queue', () => ({ runDueLeadTurns }))
vi.mock('@/lib/ai/lead-agent/follow-ups', () => ({ sendDueFollowUps }))

import { GET, maxDuration } from './route'

const call = (secret?: string) =>
  GET(
    new Request('http://t/api/ai/cron', {
      headers: secret ? { 'x-cron-secret': secret } : {},
    }),
  )

beforeEach(() => {
  runDueLeadTurns.mockReset().mockResolvedValue(2)
  sendDueFollowUps.mockReset().mockResolvedValue(1)
  recoverVoiceNotes.mockReset().mockResolvedValue(0)
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'segreto')
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /api/ai/cron', () => {
  it('runs the due turns and the due follow-ups', async () => {
    const res = await call('segreto')
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ processed: 2, follow_ups: 1 })
    expect(recoverVoiceNotes).toHaveBeenCalledWith('db')
  })

  it('stops starting things before the platform cuts it off', async () => {
    vi.useFakeTimers()
    runDueLeadTurns.mockImplementation(async () => vi.advanceTimersByTime(30_000))
    await call('segreto')
    vi.useRealTimers()
    const { budgetMs } = runDueLeadTurns.mock.calls[0][0]
    expect(budgetMs).toBeLessThan(maxDuration * 1000)
    // Follow-ups get what the turns left.
    expect(sendDueFollowUps).toHaveBeenCalledWith(budgetMs - 30_000)
  })

  it.each([undefined, 'sbagliato', 'segret0'])('refuses the secret %s', async (secret) => {
    expect((await call(secret)).status).toBe(401)
    expect(runDueLeadTurns).not.toHaveBeenCalled()
    expect(sendDueFollowUps).not.toHaveBeenCalled()
  })

  it('stays closed until a secret is configured', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '')
    expect((await call('')).status).toBe(503)
  })

  it('reports a failed run, so the scheduler shows it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    runDueLeadTurns.mockRejectedValue(new Error('db'))
    expect((await call('segreto')).status).toBe(500)
    log.mockRestore()
  })
})
