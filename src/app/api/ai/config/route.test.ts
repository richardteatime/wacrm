import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  /** Pipeline stages of the account, as the stage lookup sees them. */
  stages: [] as { id: string; account_id: string }[],
  validateCalls: [] as { provider: string; apiKey: string; baseUrl: string | null }[],
  updates: [] as Record<string, unknown>[],
  transcribe: vi.fn(),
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

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: h.stored, error: null }),
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: async () => {
          h.updates.push(patch)
          return { error: null }
        },
      }),
      insert: async () => ({ error: null }),
    }),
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

vi.mock('@/lib/ai/transcription', () => ({
  transcribe: h.transcribe,
  silence: () => 'silence',
}))

vi.mock('@/lib/ai/embeddings', () => ({
  embedTexts: async () => [],
}))

vi.mock('@/lib/ai/lead-agent/follow-up-steps', () => ({
  parseFollowUpSteps: async (_db: unknown, accountId: string, raw: unknown) => {
    if (raw === 'wrong') throw new LeadSettingsError('Follow-up 1: choose a template.')
    return [{ accountId, raw }]
  },
}))

vi.mock('@/lib/ai/lead-agent/saved-template', () => ({
  parseSavedTemplate: async (_db: unknown, accountId: string, what: string, raw: unknown) => {
    if (raw === 'wrong') throw new LeadSettingsError(`${what}: choose a template.`)
    return { accountId, raw }
  },
}))

import { POST } from './route'
import { LeadSettingsError } from '@/lib/ai/lead-agent/settings-error'
import { AiError } from '@/lib/ai/types'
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
  h.transcribe.mockReset()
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

describe('POST /api/ai/config voice notes', () => {
  const compatible = { provider: 'openai_compatible', model: 'm', base_url: 'https://8.8.8.8/v1' }
  const claude = { provider: 'anthropic', model: 'claude' }

  it('tries the model before turning the transcription on', async () => {
    const res = await post({ ...compatible, transcription_model: ' whisper ' })
    expect(res.status).toBe(200)
    expect(h.transcribe).toHaveBeenCalledWith(
      {
        provider: 'openai_compatible',
        baseUrl: 'https://8.8.8.8/v1',
        apiKey: 'plain:enc-key',
        embeddingsApiKey: null,
        transcriptionModel: 'whisper',
      },
      'silence',
    )
    expect(h.updates[0]).toMatchObject({ transcription_model: 'whisper' })
  })

  it('saves nothing when the provider cannot do it, and says why', async () => {
    h.transcribe.mockRejectedValue(new AiError('No such model', { code: 'provider_error' }))
    const res = await post({ ...compatible, transcription_model: 'whisper' })
    expect(res).toMatchObject({ status: 400, body: { error: 'Voice notes: No such model' } })
    expect(h.updates).toHaveLength(0)
  })

  it('asks for an OpenAI key next to Anthropic, stored or new', async () => {
    h.stored = { ...claude, api_key: 'enc-key' }
    const voice = { ...claude, transcription_model: 'gpt-transcribe' }
    const refused = await post(voice)
    expect(refused.status).toBe(400)
    expect(h.updates).toHaveLength(0)

    expect((await post({ ...voice, embeddings_api_key: 'new-openai' })).status).toBe(200)
    expect(h.transcribe.mock.lastCall![0]).toMatchObject({ embeddingsApiKey: 'new-openai' })

    h.stored.embeddings_api_key = 'enc-openai'
    expect((await post(voice)).status).toBe(200)
    expect(h.transcribe.mock.lastCall![0]).toMatchObject({ embeddingsApiKey: 'plain:enc-openai' })
  })

  it('does not let go of the only key that transcribes', async () => {
    h.stored = {
      ...claude,
      api_key: 'enc-key',
      embeddings_api_key: 'enc-openai',
      transcription_model: 'gpt-transcribe',
    }
    expect((await post({ ...claude, embeddings_api_key: null })).status).toBe(400)
    expect((await post({ ...claude, embeddings_api_key: null, transcription_model: null })).status).toBe(200)
    expect(h.updates).toEqual([
      expect.objectContaining({ embeddings_api_key: null, transcription_model: null }),
    ])
  })

  it('tries again when the key that transcribes changes or goes away', async () => {
    Object.assign(h.stored!, { transcription_model: 'whisper', embeddings_api_key: 'enc-openai' })
    await post({ ...compatible, embeddings_api_key: 'new-openai' })
    expect(h.transcribe.mock.lastCall![0]).toMatchObject({ embeddingsApiKey: 'new-openai' })
    // Without it the provider itself has to.
    await post({ ...compatible, embeddings_api_key: null })
    expect(h.transcribe.mock.lastCall![0]).toMatchObject({ embeddingsApiKey: null })
    expect(h.transcribe).toHaveBeenCalledTimes(2)
  })

  it('leaves a model that works alone', async () => {
    h.stored!.transcription_model = 'whisper'
    await post({ ...compatible, transcription_model: 'whisper' })
    await post(compatible)
    expect(h.transcribe).not.toHaveBeenCalled()
    expect(h.updates.map((u) => u.transcription_model)).toEqual(['whisper', 'whisper'])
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
    expect(h.updates[0]).not.toHaveProperty('materials')
    expect(h.updates[0]).not.toHaveProperty('nudge_hours')
    expect(h.updates[0]).not.toHaveProperty('missed_call_template')
  })

  it('saves the materials, or says what is wrong with one', async () => {
    const link = { kind: 'link', title: 'Work', when: 'They ask', url: 'https://acme.it/work' }
    await post({ ...base, materials: [link] })
    expect(h.updates).toMatchObject([{ materials: [link] }])
    const res = await post({ ...base, materials: [{ ...link, when: '' }] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('Material 1')
    expect(h.updates).toHaveLength(1)
  })

  it('saves when to write first, or says what is wrong with it', async () => {
    await post({ ...base, nudge_hours: [3, 20] })
    expect(h.updates).toMatchObject([{ nudge_hours: [3, 20] }])
    const res = await post({ ...base, nudge_hours: [3, 24] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('Message 2')
    expect(h.updates).toHaveLength(1)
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

  it('saves the template for missed calls, checked, or none at all', async () => {
    await post({ ...base, missed_call_template: 'raw' })
    await post({ ...base, missed_call_template: null })
    expect(h.updates.map((u) => u.missed_call_template)).toEqual([
      { accountId: 'acc-1', raw: 'raw' },
      null,
    ])
    const res = await post({ ...base, missed_call_template: 'wrong' })
    expect(res).toMatchObject({
      status: 400,
      body: { error: 'Missed call: choose a template.' },
    })
    expect(h.updates).toHaveLength(2)
  })

  it('clears the stage and the criteria when they are emptied', async () => {
    await post({ ...base, qualify_criteria: '', qualified_stage_id: null })
    expect(h.updates[0]).toMatchObject({ qualify_criteria: null, qualified_stage_id: null })
  })
})
