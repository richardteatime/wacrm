import { describe, expect, it, vi } from 'vitest'

import { buildPushPayload, PUSH_SEND_TIMEOUT_MS, sendPushToUsers, type PushClient } from './send'
import { readVapidConfig } from './vapid'

const CONFIGURED_ENV = {
  VAPID_SUBJECT: 'mailto:ops@example.com',
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'public-key',
  VAPID_PRIVATE_KEY: 'private-key',
}

type SubRow = { id: string; endpoint: string; p256dh: string; auth: string }

function fakeDb(rows: SubRow[]) {
  const calls = {
    selectFilters: [] as Array<[string, unknown]>,
    deleted: [] as string[],
    touched: [] as string[],
  }
  const db = {
    from: (table: string) => {
      expect(table).toBe('push_subscriptions')
      let op: 'select' | 'delete' | 'update' = 'select'
      const filters: Array<[string, unknown]> = []
      const builder: Record<string, unknown> = {
        select: () => builder,
        delete: () => {
          op = 'delete'
          return builder
        },
        update: () => {
          op = 'update'
          return builder
        },
        eq: (k: string, v: unknown) => {
          filters.push([k, v])
          return builder
        },
        in: (k: string, v: unknown) => {
          filters.push([k, v])
          return builder
        },
        then: (resolve: (v: unknown) => void) => {
          if (op === 'select') {
            calls.selectFilters.push(...filters)
            return resolve({ data: rows, error: null })
          }
          const id = filters.find(([k]) => k === 'id')?.[1] as string
          if (op === 'delete') calls.deleted.push(id)
          else calls.touched.push(id)
          return resolve({ data: null, error: null })
        },
      }
      return builder
    },
  }
  return { db: db as never, calls }
}

function pushError(statusCode: number) {
  return Object.assign(new Error(`push failed ${statusCode}`), { statusCode })
}

const rows: SubRow[] = [
  { id: 's-ok', endpoint: 'https://push.example/ok', p256dh: 'p1', auth: 'a1' },
  { id: 's-gone', endpoint: 'https://push.example/gone', p256dh: 'p2', auth: 'a2' },
  { id: 's-404', endpoint: 'https://push.example/missing', p256dh: 'p3', auth: 'a3' },
  { id: 's-500', endpoint: 'https://push.example/flaky', p256dh: 'p4', auth: 'a4' },
]

describe('readVapidConfig', () => {
  it('returns null when any key is missing or blank', () => {
    expect(readVapidConfig({})).toBeNull()
    expect(readVapidConfig({ ...CONFIGURED_ENV, VAPID_PRIVATE_KEY: '' })).toBeNull()
    expect(readVapidConfig({ ...CONFIGURED_ENV, NEXT_PUBLIC_VAPID_PUBLIC_KEY: ' ' })).toBeNull()
    expect(readVapidConfig({ ...CONFIGURED_ENV, VAPID_SUBJECT: undefined })).toBeNull()
  })

  it('rejects a subject that is not mailto: or https:', () => {
    expect(readVapidConfig({ ...CONFIGURED_ENV, VAPID_SUBJECT: 'ops@example.com' })).toBeNull()
  })

  it('reads all three keys', () => {
    expect(readVapidConfig(CONFIGURED_ENV)).toEqual({
      subject: 'mailto:ops@example.com',
      publicKey: 'public-key',
      privateKey: 'private-key',
    })
  })
})

describe('buildPushPayload', () => {
  it('is generic: fixed copy, relative URL, no personal data fields', () => {
    const payload = buildPushPayload('lead_received')
    expect(Object.keys(payload).sort()).toEqual(['body', 'tag', 'title', 'url'])
    expect(payload.url).toBe('/notifications')
    expect(payload.title).toBe('New lead received')
    expect(payload.body).toBe('Open wacrm to see the new lead.')
  })

  it('has something to say for every kind of alert', () => {
    const kinds = [
      'lead_received', 'lead_qualified', 'lead_needs_human', 'lead_wrote_again', 'opted_out_wrote_again',
      'ai_stopped', 'daily_limit_reached', 'appointment_booked', 'appointment_cancelled',
      'offer_viewed', 'offer_signed', 'offer_declined', 'offer_cancelled',
      'delivery_due', 'delivery_late', 'payment_late',
    ] as const
    const payloads = kinds.map(buildPushPayload)
    // A missing translation comes back as its key.
    for (const { title, body } of payloads) expect(`${title} ${body}`).not.toMatch(/Push\.|[a-z][A-Z]/)
    expect(new Set(payloads.map((p) => p.tag)).size).toBe(kinds.length)
  })
})

describe('sendPushToUsers', () => {
  it('skips cleanly when VAPID keys are not configured', async () => {
    const { db, calls } = fakeDb(rows)
    const client: PushClient = { setVapidDetails: vi.fn(), sendNotification: vi.fn() }
    const result = await sendPushToUsers(
      { accountId: 'acc-1', userIds: ['user-1'], kind: 'lead_received' },
      { db, client, env: {} },
    )
    expect(result).toEqual({ status: 'skipped', reason: 'not_configured' })
    expect(client.setVapidDetails).not.toHaveBeenCalled()
    expect(client.sendNotification).not.toHaveBeenCalled()
    expect(calls.selectFilters).toEqual([])
  })

  it('skips when there are no recipients', async () => {
    const { db } = fakeDb(rows)
    const client: PushClient = { setVapidDetails: vi.fn(), sendNotification: vi.fn() }
    const result = await sendPushToUsers(
      { accountId: 'acc-1', userIds: [], kind: 'lead_received' },
      { db, client, env: CONFIGURED_ENV },
    )
    expect(result).toEqual({ status: 'skipped', reason: 'no_recipients' })
    expect(client.sendNotification).not.toHaveBeenCalled()
  })

  it('scopes to the account, sends a generic payload with a short timeout, and deletes 404/410 subscriptions', async () => {
    const { db, calls } = fakeDb(rows)
    const sendNotification = vi.fn(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('/gone')) throw pushError(410)
      if (sub.endpoint.endsWith('/missing')) throw pushError(404)
      if (sub.endpoint.endsWith('/flaky')) throw pushError(500)
      return { statusCode: 201, body: '', headers: {} }
    })
    const client: PushClient = { setVapidDetails: vi.fn(), sendNotification }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendPushToUsers(
      { accountId: 'acc-1', userIds: ['user-1', 'user-2'], kind: 'lead_received' },
      { db, client, env: CONFIGURED_ENV },
    )

    expect(client.setVapidDetails).toHaveBeenCalledWith('mailto:ops@example.com', 'public-key', 'private-key')
    expect(calls.selectFilters).toEqual([
      ['account_id', 'acc-1'],
      ['user_id', ['user-1', 'user-2']],
    ])
    expect(sendNotification).toHaveBeenCalledTimes(4)
    for (const [sub, body, options] of sendNotification.mock.calls as unknown as Array<
      [{ endpoint: string; keys: { p256dh: string; auth: string } }, string, { timeout: number; TTL: number }]
    >) {
      expect(sub.keys).toBeDefined()
      expect(JSON.parse(body)).toEqual(buildPushPayload('lead_received'))
      expect(options.timeout).toBe(PUSH_SEND_TIMEOUT_MS)
      expect(options.timeout).toBeLessThanOrEqual(10_000)
    }
    expect(calls.deleted.sort()).toEqual(['s-404', 's-gone'])
    expect(calls.touched).toEqual(['s-ok'])
    expect(result).toEqual({ status: 'sent', attempted: 4, delivered: 1, removed: 2, failed: 1 })
    // Logs never include the endpoint (a bearer capability for the device).
    for (const args of errorSpy.mock.calls) {
      expect(JSON.stringify(args)).not.toContain('push.example')
    }
    errorSpy.mockRestore()
  })
})
