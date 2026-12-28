import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({ requireRole: vi.fn(), db: null as unknown }));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  toErrorResponse: () => Response.json({}, { status: 500 }),
}));

import { __resetRateLimitForTests } from '@/lib/rate-limit';
import { GET, PUT } from './route';

const fetchMock = vi.fn();
let db: FakeLeadDb;
const account = () => db.tables.accounts[0];
const put = async (booking_url: unknown) => {
  const res = await PUT(
    new Request('http://t/api/calendar', {
      method: 'PUT',
      body: JSON.stringify({ booking_url }),
    })
  );
  return { status: res.status, body: await res.json() };
};
const freeTime = () =>
  Response.json({
    data: { day: [{ start: new Date(Date.now() + 1e6).toISOString() }] },
  });

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(64));
  __resetRateLimitForTests();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.tables.calendar_secrets = [];
  h.db = db;
  account().booking_url = null;
  h.requireRole.mockReset();
  h.requireRole.mockResolvedValue({
    supabase: db,
    accountId: 'acc',
    userId: 'user',
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('/api/calendar', () => {
  it('saves a page that works, with a secret for its webhook', async () => {
    fetchMock.mockImplementation(async () => freeTime());
    const saved = await put(' cal.com/ada/intro?date=2026-12-29 ');
    expect(h.requireRole).toHaveBeenCalledWith('admin');
    expect(saved).toEqual({
      status: 200,
      body: {
        booking_url: 'https://cal.com/ada/intro',
        webhook_path: '/api/calendar/webhook/acc',
        webhook_secret: expect.stringMatching(/^[0-9a-f]{48}$/),
        free_times: 1,
      },
    });
    const secret = saved.body.webhook_secret;
    expect(db.tables.calendar_secrets).toEqual([
      expect.objectContaining({
        account_id: 'acc',
        secret: expect.not.stringContaining(secret),
      }),
    ]);
    expect(JSON.stringify(account())).not.toContain('secret');
    await expect((await GET()).json()).resolves.toMatchObject({
      booking_url: 'https://cal.com/ada/intro',
      webhook_secret: secret,
    });

    // It is typed in Cal.com by now: changing the page must not change it.
    const other = await put('https://cal.com/ada/demo');
    expect(other.body.webhook_secret).toBe(secret);
  });

  it.each([
    ['https://calendly.com/ada/intro', null, 400],
    ['https://cal.com/ada/gone', 404, 400],
    ['https://cal.com/ada/intro', 503, 502],
  ])('does not save %s when Cal.com says %s', async (link, says, status) => {
    account().booking_url = 'https://cal.com/ada/old';
    if (says) fetchMock.mockResolvedValue(Response.json({}, { status: says }));
    const res = await put(link);
    expect(res.status).toBe(status);
    expect(res.body.error).toEqual(expect.any(String));
    expect(account().booking_url).toBe('https://cal.com/ada/old');
  });

  it('turns bookings off', async () => {
    account().booking_url = 'https://cal.com/ada/old';
    expect((await put('')).status).toBe(200);
    expect(account().booking_url).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
