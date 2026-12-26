import { beforeEach, describe, expect, it, vi } from 'vitest'

// In-memory push_subscriptions table + auth context knobs read by the mocks.
type Row = {
  id: string
  account_id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth: string
  user_agent: string | null
}

const h = vi.hoisted(() => ({
  rows: [] as Row[],
  ctx: { accountId: 'acc-1', userId: 'user-1' } as { accountId: string; userId: string } | null,
  nextId: 1,
}))

vi.mock('@/lib/auth/account', () => {
  class UnauthorizedError extends Error {
    readonly status = 401 as const
  }
  return {
    getCurrentAccount: vi.fn(async () => {
      if (!h.ctx) throw new UnauthorizedError('Unauthorized')
      return { ...h.ctx, role: 'agent', supabase: {}, account: { id: h.ctx.accountId, name: 'A' } }
    }),
    toErrorResponse: vi.fn((err: { status?: number; message?: string }) =>
      Response.json({ error: err.message ?? 'error' }, { status: err.status ?? 500 }),
    ),
  }
})

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table !== 'push_subscriptions') throw new Error(`unexpected table ${table}`)
      let op: 'select' | 'insert' | 'update' | 'delete' = 'select'
      let payload: Partial<Row> = {}
      const filters: Array<[keyof Row, unknown]> = []
      const matches = () => h.rows.filter((r) => filters.every(([k, v]) => r[k] === v))
      const run = () => {
        if (op === 'insert') {
          if (h.rows.some((r) => r.endpoint === payload.endpoint)) {
            return { data: null, error: { code: '23505', message: 'duplicate' } }
          }
          const row = { id: `sub-${h.nextId++}`, ...payload } as Row
          h.rows.push(row)
          return { data: [{ id: row.id }], error: null }
        }
        if (op === 'update') {
          const hit = matches()
          hit.forEach((r) => Object.assign(r, payload))
          return { data: hit.map((r) => ({ id: r.id })), error: null }
        }
        if (op === 'delete') {
          const hit = matches()
          h.rows = h.rows.filter((r) => !hit.includes(r))
          return { data: hit.map((r) => ({ id: r.id })), error: null }
        }
        return { data: matches().map((r) => ({ ...r })), error: null }
      }
      const builder: Record<string, unknown> = {
        select: () => builder,
        insert: (p: Partial<Row>) => {
          op = 'insert'
          payload = p
          return builder
        },
        update: (p: Partial<Row>) => {
          op = 'update'
          payload = p
          return builder
        },
        delete: () => {
          op = 'delete'
          return builder
        },
        eq: (k: keyof Row, v: unknown) => {
          filters.push([k, v])
          return builder
        },
        maybeSingle: () => {
          const res = run()
          const list = (res.data as Row[] | null) ?? []
          return Promise.resolve({ data: list[0] ?? null, error: res.error })
        },
        then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
          try {
            resolve(run())
          } catch (e) {
            reject(e)
          }
        },
      }
      return builder
    },
  }),
}))

import { DELETE, POST } from './route'

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123'
const P256DH = 'B' + 'A'.repeat(86)
const AUTH = 'k'.repeat(22)

function req(method: 'POST' | 'DELETE', body: unknown, ua = 'Mozilla/5.0 Test') {
  return new Request('http://localhost/api/push/subscribe', {
    method,
    headers: { 'Content-Type': 'application/json', 'User-Agent': ua },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

const validBody = { endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } }

beforeEach(() => {
  h.rows = []
  h.ctx = { accountId: 'acc-1', userId: 'user-1' }
  h.nextId = 1
})

describe('POST /api/push/subscribe', () => {
  it('rejects an anonymous caller with 401 and stores nothing', async () => {
    h.ctx = null
    const res = await POST(req('POST', validBody))
    expect(res.status).toBe(401)
    expect(h.rows).toHaveLength(0)
  })

  it('stores the subscription under the session account/user, ignoring body ids', async () => {
    const res = await POST(
      req('POST', { ...validBody, account_id: 'acc-evil', user_id: 'user-evil', accountId: 'x', userId: 'y' }),
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toEqual({ ok: true })
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({
      account_id: 'acc-1',
      user_id: 'user-1',
      endpoint: ENDPOINT,
      p256dh: P256DH,
      auth: AUTH,
      user_agent: 'Mozilla/5.0 Test',
    })
  })

  it('never echoes keys or endpoint in the response', async () => {
    const res = await POST(req('POST', validBody))
    const text = await res.text()
    expect(text).not.toContain(AUTH)
    expect(text).not.toContain(P256DH)
    expect(text).not.toContain(ENDPOINT)
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['missing endpoint', { keys: { p256dh: P256DH, auth: AUTH } }],
    ['http endpoint', { ...validBody, endpoint: 'http://push.example.com/x' }],
    ['non-URL endpoint', { ...validBody, endpoint: 'not a url' }],
    ['overlong endpoint', { ...validBody, endpoint: 'https://push.example.com/' + 'a'.repeat(2100) }],
    ['missing keys', { endpoint: ENDPOINT }],
    ['bad p256dh charset', { ...validBody, keys: { p256dh: 'not base64!*', auth: AUTH } }],
    ['short auth', { ...validBody, keys: { p256dh: P256DH, auth: 'abc' } }],
    ['array body', [validBody]],
  ])('rejects %s with 400 and stores nothing', async (_label, body) => {
    const res = await POST(req('POST', body))
    expect(res.status).toBe(400)
    expect(h.rows).toHaveLength(0)
  })

  it('updates the keys of an endpoint already owned by the same user', async () => {
    await POST(req('POST', validBody))
    const newAuth = 'z'.repeat(22)
    const res = await POST(req('POST', { ...validBody, keys: { p256dh: P256DH, auth: newAuth } }))
    expect(res.status).toBe(200)
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({ user_id: 'user-1', auth: newAuth })
  })

  it('refuses to take over an endpoint owned by another user (409) and leaves it unchanged', async () => {
    h.rows.push({
      id: 'sub-other',
      account_id: 'acc-2',
      user_id: 'user-2',
      endpoint: ENDPOINT,
      p256dh: P256DH,
      auth: 'o'.repeat(22),
      user_agent: null,
    })
    const res = await POST(req('POST', validBody))
    expect(res.status).toBe(409)
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0]).toMatchObject({ user_id: 'user-2', account_id: 'acc-2', auth: 'o'.repeat(22) })
  })

  it('truncates an overlong user agent', async () => {
    await POST(req('POST', validBody, 'U'.repeat(1000)))
    expect(h.rows[0].user_agent).toHaveLength(512)
  })
})

describe('DELETE /api/push/subscribe', () => {
  it('rejects an anonymous caller with 401', async () => {
    h.ctx = null
    const res = await DELETE(req('DELETE', { endpoint: ENDPOINT }))
    expect(res.status).toBe(401)
  })

  it('deletes only the caller’s own subscription for that endpoint', async () => {
    h.rows.push(
      { id: 'a', account_id: 'acc-1', user_id: 'user-1', endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH, user_agent: null },
      { id: 'b', account_id: 'acc-2', user_id: 'user-2', endpoint: ENDPOINT + 'x', p256dh: P256DH, auth: AUTH, user_agent: null },
    )
    const res = await DELETE(req('DELETE', { endpoint: ENDPOINT }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(h.rows.map((r) => r.id)).toEqual(['b'])
  })

  it('does not delete another user’s subscription', async () => {
    h.rows.push({ id: 'b', account_id: 'acc-2', user_id: 'user-2', endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH, user_agent: null })
    const res = await DELETE(req('DELETE', { endpoint: ENDPOINT }))
    expect(res.status).toBe(200)
    expect(h.rows.map((r) => r.id)).toEqual(['b'])
  })

  it('rejects a missing endpoint with 400', async () => {
    const res = await DELETE(req('DELETE', {}))
    expect(res.status).toBe(400)
  })
})
