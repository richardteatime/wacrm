import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db'
import { buildConversationContext } from './context'

/** Minimal fake matching the query chain in buildConversationContext:
 *  from().select().eq().in().neq().order().limit() → { data, error }. */
function fakeDb(rows: unknown[]): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    neq: () => chain,
    order: () => chain,
    limit: () => Promise.resolve({ data: rows, error: null }),
  }
  return chain as unknown as SupabaseClient
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    // DB returns newest-first (created_at DESC); the fn reverses it.
    const rows = [
      { sender_type: 'customer', content_text: 'third' },
      { sender_type: 'agent', content_text: 'second' },
      { sender_type: 'customer', content_text: 'first' },
    ]
    const out = await buildConversationContext(fakeDb(rows), 'conv-1')
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      fakeDb([{ sender_type: 'bot', content_text: 'auto reply' }]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('reads voice notes once they are text, and says what they are', async () => {
    const db = new FakeLeadDb({ accountId: 'a', ownerId: 'o' })
    const rows = [
      ['customer', 'text', 'Buongiorno'],
      ['customer', 'audio', 'Vorrei un sito'],
      ['customer', 'audio', null],
      ['customer', 'audio', ''],
      ['bot', 'audio', 'a caption nobody saw'],
      ['customer', 'image', 'my shop'],
    ]
    rows.forEach(([sender_type, content_type, content_text], i) =>
      db.rawInsert('messages', {
        conversation_id: 'conv-1',
        sender_type,
        content_type,
        content_text,
        created_at: `2026-01-01T10:00:0${i}Z`,
      }),
    )
    // Three is room for the text, the voice note and our audio: what has no
    // words takes no place.
    const out = await buildConversationContext(db as unknown as SupabaseClient, 'conv-1', 3)
    expect(out).toEqual([
      { role: 'user', content: 'Buongiorno' },
      { role: 'user', content: '[voice note, transcribed automatically] Vorrei un sito' },
    ])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        { sender_type: 'customer', content_text: '   ' },
        { sender_type: 'customer', content_text: null },
        { sender_type: 'customer', content_text: 'real' },
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })
})
