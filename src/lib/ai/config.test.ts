import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

// decrypt is identity in tests so we don't depend on real ciphertext.
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => `plain:${v}`,
}))

import { loadAiConfig } from './config'

function dbReturning(row: Record<string, unknown> | null): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    maybeSingle: () => Promise.resolve({ data: row, error: null }),
  }
  return chain as unknown as SupabaseClient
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

describe('loadAiConfig requireActive', () => {
  it('returns null for an inactive config by default', async () => {
    expect(await loadAiConfig(dbReturning(ROW), 'acct')).toBeNull()
  })

  it('returns the config when requireActive is false (Playground path)', async () => {
    const config = await loadAiConfig(dbReturning(ROW), 'acct', {
      requireActive: false,
    })
    expect(config).not.toBeNull()
    expect(config!.provider).toBe('openai')
    expect(config!.baseUrl).toBeNull()
    expect(config!.apiKey).toBe('plain:enc-key')
  })

  it('returns null when there is no row', async () => {
    expect(
      await loadAiConfig(dbReturning(null), 'acct', { requireActive: false }),
    ).toBeNull()
  })
})

describe('loadAiConfig voice notes', () => {
  it('carries the model that transcribes them, when there is one', async () => {
    const row = { ...ROW, is_active: true, transcription_model: 'gpt-transcribe' }
    expect(await loadAiConfig(dbReturning(row), 'acct')).toMatchObject({
      transcriptionModel: 'gpt-transcribe',
    })
  })
})

describe('loadAiConfig lead agent', () => {
  it('is absent while the bot only answers', async () => {
    const row = { ...ROW, is_active: true, auto_reply_mode: 'answer', qualify_criteria: 'old' }
    const config = await loadAiConfig(dbReturning(row), 'acct')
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
    const config = await loadAiConfig(dbReturning(row), 'acct')
    expect(config!.leadAgent).toEqual({
      criteria: 'Budget over 1000',
      qualifiedStageId: 'stage-1',
      materials,
      missedCallTemplate,
    })
  })
})
