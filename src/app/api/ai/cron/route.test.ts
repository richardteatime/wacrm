import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runDueLeadTurns = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ai/lead-agent/queue', () => ({ runDueLeadTurns }))

import { GET, maxDuration } from './route'

const call = (secret?: string) =>
  GET(
    new Request('http://t/api/ai/cron', {
      headers: secret ? { 'x-cron-secret': secret } : {},
    }),
  )

beforeEach(() => {
  runDueLeadTurns.mockReset().mockResolvedValue(2)
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'segreto')
})
afterEach(() => vi.unstubAllEnvs())

describe('GET /api/ai/cron', () => {
  it('runs the due turns', async () => {
    const res = await call('segreto')
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ processed: 2 })
  })

  it('stops starting turns before the platform cuts it off', async () => {
    await call('segreto')
    const { budgetMs } = runDueLeadTurns.mock.calls[0][0]
    expect(budgetMs).toBeLessThan(maxDuration * 1000)
  })

  it.each([undefined, 'sbagliato', 'segret0'])('refuses the secret %s', async (secret) => {
    expect((await call(secret)).status).toBe(401)
    expect(runDueLeadTurns).not.toHaveBeenCalled()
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
