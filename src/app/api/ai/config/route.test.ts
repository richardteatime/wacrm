import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  /** Pipeline stages of the account, as the stage lookup sees them. */
  stages: [] as { id: string; account_id: string }[],
  validateCalls: [] as { provider: string; apiKey: string; baseUrl: string | null }[],
  updates: [] as Record<string, unknown>[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => {
    throw new Error('not used')
  },
  requireRole: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'admin',
    supabase: {
      from: (table: string) => ({
        select: () => ({
          eq: (_column: string, id: string) => ({
            maybeSingle: async () => ({ data: h.stored, error: null }),
            eq: (_scope: string, accountId: string) => ({
              maybeSingle: async () => ({
                data:
                  table === 'pipeline_stages'
                    ? (h.stages.find((s) => s.id === id && s.account_id === accountId) ?? null)
                    : null,
                error: null,
              }),
            }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: async () => {
            h.updates.push(patch)
            return { error: null }
          },
        }),
      }),
    },
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 403,
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (value: string) => `plain:${value}`,
  encrypt: (value: string) => `enc:${value}`,
}))

vi.mock('@/lib/ai/validate', () => ({
  validateAiCredentials: async (cfg: { provider: string; apiKey: string; baseUrl: string | null }) => {
    h.validateCalls.push({ provider: cfg.provider, apiKey: cfg.apiKey, baseUrl: cfg.baseUrl })
  },
}))

vi.mock('@/lib/ai/embeddings', () => ({
  embedTexts: async () => [],
}))

vi.mock('@/lib/ai/lead-agent/follow-up-steps', () => {
  class FollowUpStepError extends Error {}
  return {
    FollowUpStepError,
    parseFollowUpSteps: async (_db: unknown, accountId: string, raw: unknown) => {
      if (raw === 'wrong') throw new FollowUpStepError('Follow-up 1: choose a template.')
      return [{ accountId, raw }]
    },
  }
})

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://t/api/ai/config', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ) as unknown as Promise<{ status: number; body: Record<string, unknown> }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.validateCalls = []
  h.updates = []
  h.stored = {
    id: 'cfg-1',
    provider: 'openai_compatible',
    model: 'm',
    base_url: 'https://8.8.8.8/v1',
    api_key: 'enc-key',
  }
})

describe('POST /api/ai/config stored key reuse', () => {
  it('keeps the stored key when only non-credential fields change', async () => {
    const res = await post({
      provider: 'openai_compatible',
      model: 'm',
      base_url: 'https://8.8.8.8/v1',
      system_prompt: 'Be brief',
    })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(1)
    expect(h.updates[0]).not.toHaveProperty('api_key')
  })

  it('reuses the stored key when the model changes on the same endpoint', async () => {
    const res = await post({ provider: 'openai_compatible', model: 'm2', base_url: 'https://8.8.8.8/v1/' })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toEqual([
      { provider: 'openai_compatible', apiKey: 'plain:enc-key', baseUrl: 'https://8.8.8.8/v1/' },
    ])
  })

  it('refuses to move the stored key to a new base URL', async () => {
    const res = await post({ provider: 'openai_compatible', model: 'm', base_url: 'https://1.1.1.1/v1' })
    expect(res.status).toBe(400)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })

  it('refuses to move the stored key to a new provider', async () => {
    const res = await post({ provider: 'anthropic', model: 'claude' })
    expect(res.status).toBe(400)
    expect(h.validateCalls).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
  })

  it('saves a new base URL together with a freshly entered key', async () => {
    const res = await post({
      provider: 'openai_compatible',
      model: 'm',
      base_url: 'https://1.1.1.1/v1',
      api_key: 'new-key',
    })
    expect(res.status).toBe(200)
    expect(h.validateCalls).toEqual([
      { provider: 'openai_compatible', apiKey: 'new-key', baseUrl: 'https://1.1.1.1/v1' },
    ])
    expect(h.updates[0]).toMatchObject({ base_url: 'https://1.1.1.1/v1', api_key: 'enc:new-key' })
  })
})

describe('POST /api/ai/config lead agent settings', () => {
  const base = {
    provider: 'openai_compatible',
    model: 'm',
    base_url: 'https://8.8.8.8/v1',
    system_prompt: 'We are Acme',
  }

  it('saves the mode, the criteria and a stage of this account', async () => {
    h.stages = [{ id: 'stage-1', account_id: 'acc-1' }]
    const res = await post({
      ...base,
      auto_reply_mode: 'qualify',
      qualify_criteria: '  Budget over 1000  ',
      qualified_stage_id: 'stage-1',
    })
    expect(res.status).toBe(200)
    expect(h.updates[0]).toMatchObject({
      auto_reply_mode: 'qualify',
      qualify_criteria: 'Budget over 1000',
      qualified_stage_id: 'stage-1',
    })
  })

  it('refuses a stage of another account', async () => {
    h.stages = [{ id: 'stage-9', account_id: 'acc-2' }]
    const res = await post({ ...base, qualified_stage_id: 'stage-9' })
    expect(res.status).toBe(400)
    expect(h.updates).toHaveLength(0)
  })

  it('refuses to qualify leads for a business it knows nothing about', async () => {
    const res = await post({ ...base, system_prompt: ' ', auto_reply_mode: 'qualify' })
    expect(res.status).toBe(400)
    expect(h.updates).toHaveLength(0)
  })

  it('refuses an unknown mode', async () => {
    const res = await post({ ...base, auto_reply_mode: 'sell' })
    expect(res.status).toBe(400)
  })

  it('leaves them alone when the caller does not send them', async () => {
    await post(base)
    expect(h.updates[0]).not.toHaveProperty('auto_reply_mode')
    expect(h.updates[0]).not.toHaveProperty('qualify_criteria')
    expect(h.updates[0]).not.toHaveProperty('qualified_stage_id')
    expect(h.updates[0]).not.toHaveProperty('followup_steps')
  })

  it('saves the follow-ups as they were checked', async () => {
    await post({ ...base, followup_steps: 'raw' })
    expect(h.updates[0]).toMatchObject({ followup_steps: [{ accountId: 'acc-1', raw: 'raw' }] })
  })

  it('says what is wrong with a follow-up, and saves nothing', async () => {
    const res = await post({ ...base, followup_steps: 'wrong' })
    expect(res).toMatchObject({
      status: 400,
      body: { error: 'Follow-up 1: choose a template.' },
    })
    expect(h.updates).toHaveLength(0)
  })

  it('clears the stage and the criteria when they are emptied', async () => {
    await post({ ...base, qualify_criteria: '', qualified_stage_id: null })
    expect(h.updates[0]).toMatchObject({ qualify_criteria: null, qualified_stage_id: null })
  })
})
