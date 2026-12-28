import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => `plain:${v}`,
}))

const adminMock = vi.fn()
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => adminMock(),
}))

import { loadAiConfig } from './config'

const eqCalls: Array<[string, unknown]> = []

function dbReturning(row: Record<string, unknown> | null) {
  const chain: Record<string, unknown> = {
    from: () => chain,
    select: () => chain,
    eq: (col: string, val: unknown) => {
      eqCalls.push([col, val])
      return chain
    },
    maybeSingle: () => Promise.resolve({ data: row, error: null }),
  }
  return chain
}

const ROW = {
  provider: 'openai',
  model: 'gpt-x',
  base_url: null,
  api_key: 'enc-key',
  system_prompt: null,
  is_active: false,
  auto_reply_enabled: false,
  auto_reply_max_per_conversation: 3,
  embeddings_api_key: null,
}

beforeEach(() => {
  eqCalls.length = 0
  adminMock.mockReset()
})

describe('loadAiConfig requireActive', () => {
  it('returns null for an inactive config by default', async () => {
    adminMock.mockReturnValue(dbReturning(ROW))
    expect(await loadAiConfig('acct')).toBeNull()
  })

  it('returns the config when requireActive is false (Playground path)', async () => {
    adminMock.mockReturnValue(dbReturning(ROW))
    const config = await loadAiConfig('acct', { requireActive: false })
    expect(config).not.toBeNull()
    expect(config!.provider).toBe('openai')
    expect(config!.baseUrl).toBeNull()
    expect(config!.apiKey).toBe('plain:enc-key')
  })

  it('returns null when there is no row', async () => {
    adminMock.mockReturnValue(dbReturning(null))
    expect(await loadAiConfig('acct', { requireActive: false })).toBeNull()
  })

  it('reads through the service-role client scoped by account_id', async () => {
    adminMock.mockReturnValue(dbReturning(ROW))
    await loadAiConfig('acct-123', { requireActive: false })
    expect(adminMock).toHaveBeenCalled()
    expect(eqCalls).toContainEqual(['account_id', 'acct-123'])
  })
})

describe('loadAiConfig voice notes', () => {
  it('carries the model that transcribes them, when there is one', async () => {
    const row = { ...ROW, is_active: true, transcription_model: 'gpt-transcribe' }
    adminMock.mockReturnValue(dbReturning(row))
    expect(await loadAiConfig('acct')).toMatchObject({
      transcriptionModel: 'gpt-transcribe',
    })
  })
})

describe('loadAiConfig lead agent', () => {
  it('is absent while the bot only answers', async () => {
    const row = { ...ROW, is_active: true, auto_reply_mode: 'answer', qualify_criteria: 'old' }
    adminMock.mockReturnValue(dbReturning(row))
    const config = await loadAiConfig('acct')
    expect(config).not.toHaveProperty('leadAgent')
  })

  it('carries its settings in qualify mode', async () => {
    const materials = [{ kind: 'link', title: 'Work', when: 'asked', url: 'https://a.it' }]
    const missedCallTemplate = { template: 'sorry', language: 'it', variables: {} }
    const row = {
      ...ROW,
      is_active: true,
      auto_reply_mode: 'qualify',
      qualify_criteria: 'Budget over 1000',
      qualified_stage_id: 'stage-1',
      materials,
      missed_call_template: missedCallTemplate,
    }
    adminMock.mockReturnValue(dbReturning(row))
    const config = await loadAiConfig('acct')
    expect(config!.leadAgent).toEqual({
      criteria: 'Budget over 1000',
      qualifiedStageId: 'stage-1',
      materials,
      missedCallTemplate,
    })
  })
})
