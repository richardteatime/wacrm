import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  db: null as unknown,
  getCurrentAccount: vi.fn(),
  after: vi.fn(),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: h.after,
}));
vi.mock('@/lib/auth/account', async (original) => ({
  ...(await original<typeof import('@/lib/auth/account')>()),
  getCurrentAccount: h.getCurrentAccount,
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/push/send', () => ({ sendPushToUsers: vi.fn() }));

import { UnauthorizedError } from '@/lib/auth/account';
import { __resetRateLimitForTests, RATE_LIMITS } from '@/lib/rate-limit';
import { anOffer, SETTINGS } from '@/lib/sales/testing/samples';
import { POST } from './route';

let db: FakeLeadDb;
const offer = () => db.tables.offers[0];

async function post(
  body: unknown,
  token = 'the-link',
  type = 'application/json'
) {
  const response = await POST(
    new Request('http://localhost', {
      method: 'POST',
      headers: {
        'content-type': type,
        'x-forwarded-for': '10.0.0.1',
        'user-agent': 'A phone',
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token }) }
  );
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  __resetRateLimitForTests();
  h.after.mockReset();
  h.getCurrentAccount
    .mockReset()
    .mockRejectedValue(new UnauthorizedError('nobody'));
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  h.db = db;
  db.rawInsert('sales_settings', { account_id: 'acc', ...SETTINGS });
  db.rawInsert('offers', {
    ...anOffer({ valid_until: '2099-01-01' }),
    account: { name: 'The Shop', time_zone: 'Europe/Rome' },
    clients: [],
  });
});

describe('POST /api/offer/:token', () => {
  it('is for whoever has the link, and nobody else', async () => {
    expect(await post({ action: 'view' }, 'a-guess')).toMatchObject({
      status: 404,
      body: { code: 'notFound' },
    });
  });

  it('opens it, then takes the signature with where it came from', async () => {
    const { body } = await post({ action: 'view' });
    expect(body.offer.status).toBe('viewed');
    const { status, body: after } = await post({
      action: 'sign',
      digest: body.offer.digest,
      buyer: { name: 'Marta', tax_id: 'BNC', address: '1 Low Street' },
      accepts: true,
      approves: 'Marta',
    });
    expect(status).toBe(200);
    expect(after.offer).toMatchObject({
      status: 'signed',
      signed: { name: 'Marta' },
    });
    expect(offer().signature).toMatchObject({
      ip: '10.0.0.1',
      user_agent: 'A phone',
    });
  });

  it('says in words why it cannot be signed', async () => {
    expect(await post({ action: 'sign' })).toEqual({
      status: 409,
      body: { code: 'offerChanged', error: expect.stringContaining('changed') },
    });
  });

  it('takes back what they have signed, with where that came from', async () => {
    const { body } = await post({ action: 'view' });
    await post({
      action: 'sign',
      digest: body.offer.digest,
      buyer: { name: 'Marta', tax_id: 'BNC', address: '1 Low Street' },
      accepts: true,
      approves: 'Marta',
    });
    expect(await post({ action: 'cancel', reply_to: '' })).toMatchObject({
      status: 400,
      body: { code: 'replyTo' },
    });
    const { body: reply } = await post({
      action: 'cancel',
      reply_to: 'marta@example.test',
    });
    expect(reply.offer).toMatchObject({
      status: 'cancelled',
      cancelled: { reply_to: 'marta@example.test' },
    });
    expect(offer().cancellation).toMatchObject({
      ip: '10.0.0.1',
      user_agent: 'A phone',
    });
    expect(h.after).toHaveBeenCalledTimes(1);
  });

  it('listens to nothing another site can make their browser send', async () => {
    for (const type of ['text/plain', 'text/plain; x=application/json']) {
      const reply = await post({ action: 'decline' }, 'the-link', type);
      expect(reply.status).toBe(409);
    }
    expect(offer().declined_at).toBeNull();
  });

  it('takes a no', async () => {
    const { body } = await post({ action: 'decline' });
    expect(body.offer.status).toBe('declined');
  });

  it('lets our own people look, and nothing more', async () => {
    h.getCurrentAccount.mockResolvedValue({ accountId: 'acc' });
    expect((await post({ action: 'view' })).body.offer.status).toBe('sent');
    for (const action of ['decline', 'sign', 'cancel', undefined]) {
      expect(await post({ action })).toMatchObject({
        status: 400,
        body: { code: 'previewOnly' },
      });
    }
    expect(offer()).toMatchObject({ viewed_at: null, declined_at: null });
    // Whoever has a CRM of their own is a client like any other.
    h.getCurrentAccount.mockResolvedValue({ accountId: 'another' });
    expect((await post({ action: 'view' })).body.offer.status).toBe('viewed');
  });

  it('gives up on scripts', async () => {
    for (let i = 0; i < RATE_LIMITS.offerPage.limit; i++) {
      await post({ action: 'view' });
    }
    expect((await post({ action: 'view' })).status).toBe(429);
  });
});
