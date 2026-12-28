import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { reopenClosedConversation } from './reopen'

/**
 * Regression cover for issue #409's "closed conversation lockout": an
 * inbound message bumped `unread_count` but never touched `status`, so a
 * closed thread accumulated unread customer messages while still reading
 * as resolved and staying out of the inbox's Open filter.
 */

interface Recorded {
  table: string
  payload: Record<string, unknown> | null
  filters: [string, unknown][]
}

/** Chainable stub shaped like the bit of postgrest this touches. */
function stubClient(error: { message: string } | null = null) {
  const calls: Recorded[] = []

  const client = {
    from(table: string) {
      const rec: Recorded = { table, payload: null, filters: [] }
      calls.push(rec)
      const builder = {
        update(payload: Record<string, unknown>) {
          rec.payload = payload
          return builder
        },
        eq(column: string, value: unknown) {
          rec.filters.push([column, value])
          return builder
        },
        then(onFulfilled: (v: { error: unknown }) => unknown) {
          return Promise.resolve({ error }).then(onFulfilled)
        },
      }
      return builder
    },
  }

  return { client: client as unknown as SupabaseClient, calls }
}

describe('reopenClosedConversation', () => {
  it('flips a closed conversation back to open', async () => {
    const { client, calls } = stubClient()

    await reopenClosedConversation(client, 'conv-1')

    expect(calls).toHaveLength(1)
    expect(calls[0].table).toBe('conversations')
    expect(calls[0].payload).toMatchObject({ status: 'open' })
    expect(calls[0].payload).toHaveProperty('updated_at')
  })

  it('only touches the row if it is closed at that moment', async () => {
    // The webhook read the row before downloading the message's media. The
    // AI lead agent may have closed it since, and an open or pending thread
    // must stay as it is.
    const { client, calls } = stubClient()

    await reopenClosedConversation(client, 'conv-1')

    expect(calls[0].filters).toEqual([
      ['id', 'conv-1'],
      ['status', 'closed'],
    ])
  })

  it('swallows a failed update so inbound processing continues', async () => {
    // Throwing here would abort the webhook and make Meta redeliver the
    // message — a worse outcome than a thread that stays closed.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = stubClient({ message: 'permission denied' })

    await expect(
      reopenClosedConversation(client, 'conv-1'),
    ).resolves.toBeUndefined()

    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
