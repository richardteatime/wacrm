import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db'

const h = vi.hoisted(() => ({
  db: null as unknown,
  after: vi.fn(),
  enqueueLeadTurn: vi.fn(),
  reopenLastMessage: vi.fn(),
  runDueLeadTurns: vi.fn(),
}))
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: h.after,
}))
vi.mock('@/lib/auth/account', async (original) => ({
  ...(await original<typeof import('@/lib/auth/account')>()),
  requireRole: async () => ({ supabase: asMember, accountId: 'acc', userId: 'sara' }),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => h.db }))
vi.mock('@/lib/ai/lead-agent/queue', () => ({
  enqueueLeadTurn: h.enqueueLeadTurn,
  reopenLastMessage: h.reopenLastMessage,
  runDueLeadTurns: h.runDueLeadTurns,
}))

import { POST } from './route'

let db: FakeLeadDb
const HOUR = 3_600_000
/** What a member may read, as after migration 092. */
const asMember = {
  from(table: string) {
    if (table === 'ai_configs') throw new Error('permission denied')
    return db.from(table)
  },
}

const call = (body: unknown, conversationId = 'conv') =>
  POST(
    new Request('http://t', { method: 'POST', body: JSON.stringify(body) }),
    { params: Promise.resolve({ conversationId }) },
  )
const wrote = (sender_type: string, hoursAgo: number, status = 'delivered') =>
  db.rawInsert('messages', {
    conversation_id: 'conv',
    sender_type,
    status,
    created_at: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  })

beforeEach(() => {
  h.after.mockReset()
  h.enqueueLeadTurn.mockReset().mockResolvedValue(undefined)
  h.reopenLastMessage.mockReset().mockResolvedValue(undefined)
  h.runDueLeadTurns.mockReset().mockResolvedValue(1)
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' })
  h.db = db
  db.rawInsert('conversations', {
    id: 'conv',
    account_id: 'acc',
    assigned_agent_id: 'luca',
    ai_autoreply_disabled: true,
    ai_reply_count: 7,
    ai_handoff_summary: 'x',
  })
  db.rawInsert('ai_configs', {
    account_id: 'acc',
    is_active: true,
    auto_reply_enabled: true,
    auto_reply_mode: 'qualify',
  })
})

describe('POST /api/ai/autoreply/:conversationId', () => {
  it('gives the chat to who takes it over', async () => {
    wrote('customer', 1)
    expect((await call({ paused: true, assign_to_me: true })).status).toBe(200)
    expect(db.tables.conversations[0]).toMatchObject({
      assigned_agent_id: 'sara',
      ai_autoreply_disabled: true,
    })
    expect(h.enqueueLeadTurn).not.toHaveBeenCalled()
  })

  it('gives it back to the agent, who answers who is waiting', async () => {
    wrote('customer', 1)
    wrote('bot', 0.5, 'failed')
    expect((await call({ paused: false })).status).toBe(200)
    expect(db.tables.conversations[0]).toMatchObject({
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_handoff_summary: null,
    })
    expect(h.reopenLastMessage).toHaveBeenCalledWith(db, 'conv')
    expect(h.enqueueLeadTurn).toHaveBeenCalledWith(db, {
      accountId: 'acc',
      conversationId: 'conv',
    })
    await h.after.mock.calls[0][0]()
    expect(h.runDueLeadTurns).toHaveBeenCalledWith({ conversationId: 'conv' })
  })

  it.each<[string, () => void]>([
    ['nobody has written yet', () => {}],
    [
      'the last word was ours',
      () => {
        wrote('customer', 2)
        wrote('agent', 1)
      },
    ],
    ['WhatsApp takes no more free messages', () => wrote('customer', 25)],
    [
      'the agent is off',
      () => {
        wrote('customer', 1)
        db.tables.ai_configs[0].auto_reply_enabled = false
      },
    ],
  ])('writes nothing when %s', async (_name, arrange) => {
    arrange()
    expect((await call({ paused: false })).status).toBe(200)
    expect(h.enqueueLeadTurn).not.toHaveBeenCalled()
  })

  it('has given the chat back even if the agent cannot be told', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    wrote('customer', 1)
    h.enqueueLeadTurn.mockRejectedValue(new Error('db'))
    expect((await call({ paused: false })).status).toBe(200)
    expect(db.tables.conversations[0].ai_autoreply_disabled).toBe(false)
    log.mockRestore()
  })

  it('says no to a chat of somebody else', async () => {
    expect((await call({ paused: false }, 'other')).status).toBe(404)
    expect((await call({})).status).toBe(400)
  })
})
