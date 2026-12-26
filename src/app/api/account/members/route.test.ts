import { beforeEach, describe, expect, it, vi } from 'vitest'

import messages from '@app-messages'

type Result = { data: unknown; error: unknown }

const h = vi.hoisted(() => ({
  role: 'admin' as string,
  rateLimited: false,
  calls: [] as string[],
  rateKeys: [] as string[],
  getCurrentAccountCalls: 0,
  emailPrecheck: { data: [], error: null } as Result,
  createUser: {
    data: { user: { id: 'new-user-1', email: 'new@example.com' } },
    error: null,
  } as Result,
  createUserArgs: [] as unknown[],
  deleteUserArgs: [] as unknown[],
  deleteUserResult: { data: {}, error: null } as Result,
  profileLookup: { data: { account_id: 'acc-personal-1' }, error: null } as Result,
  accountDelete: { data: null, error: null } as Result,
  accountDeleteFilters: [] as Array<Array<[string, unknown]>>,
  rpcArgs: [] as Array<{ name: string; args: unknown }>,
  rpcResult: { data: null, error: null } as Result,
  membersList: {
    data: [
      {
        user_id: 'owner-1',
        full_name: 'Owner',
        email: 'owner@example.com',
        avatar_url: null,
        account_role: 'owner',
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    error: null,
  } as Result,
}))

class FakeForbidden extends Error {
  readonly status = 403 as const
}

function builder(table: string, client: 'admin' | 'user') {
  const filters: Array<[string, unknown]> = []
  let op = 'select'
  const chain: Record<string, unknown> = {}
  const resolve = (): Result => {
    if (client === 'user') return h.membersList
    if (table === 'profiles' && op === 'select') {
      const byEmail = filters.find(([col]) => col === 'email')
      if (byEmail) {
        h.calls.push(`precheck:${String(byEmail[1])}`)
        return h.emailPrecheck
      }
      h.calls.push('profileLookup')
      return h.profileLookup
    }
    if (table === 'accounts' && op === 'delete') {
      h.calls.push('deleteAccount')
      h.accountDeleteFilters.push([...filters])
      return h.accountDelete
    }
    h.calls.push(`unexpected:${table}:${op}`)
    return { data: null, error: { message: 'unexpected' } }
  }
  Object.assign(chain, {
    select: () => chain,
    delete: () => {
      op = 'delete'
      return chain
    },
    eq: (col: string, val: unknown) => {
      filters.push([col, val])
      return chain
    },
    order: () => chain,
    limit: () => chain,
    maybeSingle: () => Promise.resolve(resolve()),
    single: () => Promise.resolve(resolve()),
    then: (ok: (v: Result) => unknown, fail?: (e: unknown) => unknown) =>
      Promise.resolve(resolve()).then(ok, fail),
  })
  return chain
}

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: vi.fn(async () => {
    h.getCurrentAccountCalls += 1
    return {
      userId: 'admin-1',
      accountId: 'acc-team',
      role: h.role,
      supabase: { from: (t: string) => builder(t, 'user') },
    }
  }),
  requireRole: vi.fn(async (min: string) => {
    const order = ['viewer', 'agent', 'admin', 'owner']
    if (order.indexOf(h.role) < order.indexOf(min)) {
      throw new FakeForbidden('forbidden')
    }
    return {
      userId: 'admin-1',
      accountId: 'acc-team',
      role: h.role,
      supabase: {},
    }
  }),
  toErrorResponse: vi.fn((err: unknown) =>
    Response.json(
      { error: 'auth' },
      { status: err instanceof FakeForbidden ? 403 : 500 },
    ),
  ),
}))

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (key: string) => {
    h.rateKeys.push(key)
    return { success: !h.rateLimited }
  },
  rateLimitResponse: () => Response.json({ error: 'limited' }, { status: 429 }),
  RATE_LIMITS: { adminAction: { limit: 30, windowMs: 60_000 } },
}))

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (t: string) => builder(t, 'admin'),
    rpc: (name: string, args: unknown) => {
      h.calls.push(`rpc:${name}`)
      h.rpcArgs.push({ name, args })
      return Promise.resolve(h.rpcResult)
    },
    auth: {
      admin: {
        createUser: (args: unknown) => {
          h.calls.push('createUser')
          h.createUserArgs.push(args)
          return Promise.resolve(h.createUser)
        },
        deleteUser: (id: unknown) => {
          h.calls.push('deleteUser')
          h.deleteUserArgs.push(id)
          return Promise.resolve(h.deleteUserResult)
        },
      },
    },
  }),
}))

import { GET, POST } from './route'

const PASSWORD = 'Sup3r-Secret-Pass!'
const apiMembers = messages.Api.account.members

function post(body: unknown, raw = false) {
  return POST(
    new Request('http://localhost/api/account/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw ? (body as string) : JSON.stringify(body),
    }),
  )
}

const valid = {
  email: '  New@Example.COM ',
  password: PASSWORD,
  fullName: '  Mario Rossi ',
  role: 'agent',
}

let logSpies: Array<ReturnType<typeof vi.spyOn>> = []

function loggedText(): string {
  return logSpies
    .flatMap((spy) => spy.mock.calls)
    .map((args: unknown[]) =>
      JSON.stringify(args.map((a: unknown) => (a instanceof Error ? a.message : a))),
    )
    .join('\n')
}

beforeEach(() => {
  h.role = 'admin'
  h.rateLimited = false
  h.calls = []
  h.rateKeys = []
  h.getCurrentAccountCalls = 0
  h.emailPrecheck = { data: [], error: null }
  h.createUser = {
    data: { user: { id: 'new-user-1', email: 'new@example.com' } },
    error: null,
  }
  h.createUserArgs = []
  h.deleteUserArgs = []
  h.deleteUserResult = { data: {}, error: null }
  h.profileLookup = { data: { account_id: 'acc-personal-1' }, error: null }
  h.accountDelete = { data: null, error: null }
  h.accountDeleteFilters = []
  h.rpcArgs = []
  h.rpcResult = { data: null, error: null }
  logSpies = [
    vi.spyOn(console, 'error').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'info').mockImplementation(() => {}),
  ]
})

describe('POST /api/account/members — direct member creation', () => {
  it('creates a confirmed user, attaches them to the caller account and never echoes the password', async () => {
    const res = await post(valid)
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json).toEqual({
      member: { user_id: 'new-user-1', email: 'new@example.com', role: 'agent' },
    })
    expect(JSON.stringify(json)).not.toContain(PASSWORD)

    expect(h.createUserArgs).toEqual([
      {
        email: 'new@example.com',
        password: PASSWORD,
        email_confirm: true,
        user_metadata: { full_name: 'Mario Rossi' },
      },
    ])
    expect(h.rpcArgs).toEqual([
      {
        name: 'attach_created_member',
        args: { p_user_id: 'new-user-1', p_account_id: 'acc-team', p_role: 'agent' },
      },
    ])
    expect(h.calls).toEqual([
      'precheck:new@example.com',
      'createUser',
      'profileLookup',
      'rpc:attach_created_member',
    ])
    expect(h.deleteUserArgs).toEqual([])
    expect(h.rateKeys).toEqual(['admin:memberCreate:admin-1'])
    expect(loggedText()).not.toContain(PASSWORD)
  })

  it.each(['admin', 'viewer'])('accepts the %s role', async (role) => {
    const res = await post({ ...valid, role, fullName: undefined })
    expect(res.status).toBe(201)
    expect(h.createUserArgs).toEqual([
      {
        email: 'new@example.com',
        password: PASSWORD,
        email_confirm: true,
        user_metadata: { full_name: '' },
      },
    ])
    expect((h.rpcArgs[0].args as { p_role: string }).p_role).toBe(role)
  })

  it.each(['agent', 'viewer'])('rejects a %s with 403 and never touches Auth', async (role) => {
    h.role = role
    const res = await post(valid)
    expect(res.status).toBe(403)
    expect(h.calls).toEqual([])
    expect(h.createUserArgs).toEqual([])
  })

  it('returns 429 when rate limited without touching Auth', async () => {
    h.rateLimited = true
    const res = await post(valid)
    expect(res.status).toBe(429)
    expect(h.calls).toEqual([])
  })

  it.each([
    ['a malformed JSON body', 'not-json', true, apiMembers.bodyInvalid],
    ['a missing email', { ...valid, email: undefined }, false, apiMembers.emailInvalid],
    ['an invalid email', { ...valid, email: 'not-an-email' }, false, apiMembers.emailInvalid],
    ['a short password', { ...valid, password: 'short-pass1' }, false, apiMembers.passwordInvalid],
    ['a non-string password', { ...valid, password: 123456789012 }, false, apiMembers.passwordInvalid],
    ['the owner role', { ...valid, role: 'owner' }, false, apiMembers.createRoleInvalid],
    ['an unknown role', { ...valid, role: 'superuser' }, false, apiMembers.createRoleInvalid],
    ['a too-long full name', { ...valid, fullName: 'x'.repeat(121) }, false, apiMembers.fullNameTooLong],
  ])('rejects %s with 400 and no Auth call', async (_label, body, raw, message) => {
    const res = await post(body, raw)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(message).toEqual(expect.any(String))
    expect(json.error).toBe(message)
    expect(h.calls).toEqual([])
    expect(loggedText()).not.toContain(PASSWORD)
  })

  it('returns 409 when a profile already uses the email, without creating or deleting anyone', async () => {
    h.emailPrecheck = { data: [{ user_id: 'someone-else' }], error: null }
    const res = await post(valid)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(apiMembers.emailExists)
    expect(h.calls).toEqual(['precheck:new@example.com'])
    expect(h.deleteUserArgs).toEqual([])
  })

  it.each([
    [{ code: 'email_exists', status: 422, message: 'A user with this email address has already been registered' }],
    [{ code: 'user_already_exists', status: 422, message: 'User already registered' }],
    [{ status: 422, message: 'A user with this email address has already been registered' }],
  ])('maps a duplicate Auth error to 409 and never attaches or deletes', async (error) => {
    h.createUser = { data: { user: null }, error }
    const res = await post(valid)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(apiMembers.emailExists)
    expect(h.calls).toEqual(['precheck:new@example.com', 'createUser'])
    expect(h.rpcArgs).toEqual([])
    expect(h.deleteUserArgs).toEqual([])
  })

  it('returns 500 on a non-duplicate Auth error without attaching', async () => {
    h.createUser = { data: { user: null }, error: { status: 500, code: 'unexpected_failure', message: 'boom new@example.com' } }
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect((await res.json()).error).toBe(apiMembers.createFailed)
    expect(h.calls).toEqual(['precheck:new@example.com', 'createUser'])
    expect(loggedText()).not.toContain(PASSWORD)
    expect(loggedText()).not.toContain('new@example.com')
  })

  it('returns 500 when Auth returns no user id', async () => {
    h.createUser = { data: { user: null }, error: null }
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect(h.rpcArgs).toEqual([])
  })

  it('compensates an attach failure by deleting the personal account before the auth user', async () => {
    h.rpcResult = { data: null, error: { code: '23505', message: 'profile has other members' } }
    const res = await post(valid)
    expect(res.status).toBe(500)
    const json = await res.json()
    expect(json.error).toBe(apiMembers.createFailed)
    expect(JSON.stringify(json)).not.toContain(PASSWORD)
    expect(h.calls).toEqual([
      'precheck:new@example.com',
      'createUser',
      'profileLookup',
      'rpc:attach_created_member',
      'deleteAccount',
      'deleteUser',
    ])
    expect(h.accountDeleteFilters).toEqual([
      [
        ['owner_user_id', 'new-user-1'],
        ['id', 'acc-personal-1'],
      ],
    ])
    expect(h.deleteUserArgs).toEqual(['new-user-1'])
    const logs = loggedText()
    expect(logs).not.toContain(PASSWORD)
    expect(logs).not.toContain('new@example.com')
    expect(logs).toContain('new-user-1')
  })

  it('treats a missing profile as a 500 and compensates any orphan account then the auth user', async () => {
    h.profileLookup = { data: null, error: null }
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect(h.rpcArgs).toEqual([])
    expect(h.calls).toEqual([
      'precheck:new@example.com',
      'createUser',
      'profileLookup',
      'deleteAccount',
      'deleteUser',
    ])
    expect(h.accountDeleteFilters).toEqual([[['owner_user_id', 'new-user-1']]])
    expect(h.deleteUserArgs).toEqual(['new-user-1'])
  })

  it('returns 500 when the email precheck fails, without creating a user', async () => {
    h.emailPrecheck = { data: null, error: { message: 'db down' } }
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect(h.calls).toEqual(['precheck:new@example.com'])
  })
})

describe('GET /api/account/members — preserved', () => {
  it('still lists members with emails for an admin', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      members: [
        {
          user_id: 'owner-1',
          full_name: 'Owner',
          email: 'owner@example.com',
          avatar_url: null,
          role: 'owner',
          joined_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    })
    expect(h.calls).toEqual([])
  })
})
