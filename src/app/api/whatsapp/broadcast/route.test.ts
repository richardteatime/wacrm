import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  db: null as unknown,
  sendTemplateMessage: vi.fn(),
}));
vi.mock('@/lib/auth/account', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireRole: async () => ({
    supabase: h.db,
    accountId: 'acc',
    userId: 'user',
  }),
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: h.sendTemplateMessage,
}));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }));
vi.mock('@/lib/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkRateLimit: () => ({ success: true }),
}));

import { POST } from './route';

let db: FakeLeadDb;

function contact(phone: string, via?: string, accountId = 'acc') {
  db.rawInsert('contacts', {
    account_id: accountId,
    phone,
    opted_out_at: via ? '2026-12-28T10:00:00Z' : null,
    opted_out_via: via ?? null,
  });
}

function template(category: string) {
  db.tables.message_templates = [
    {
      id: 'tpl',
      account_id: 'acc',
      user_id: 'user',
      name: 'promo',
      language: 'it',
      category,
      body_text: 'Ciao',
      created_at: '2026-01-01T00:00:00Z',
    },
  ];
}

/** Phones that got the template, and what the route says about each. */
async function broadcast(...phones: string[]) {
  h.sendTemplateMessage.mockClear();
  const res = await POST(
    new Request('http://localhost/api/whatsapp/broadcast', {
      method: 'POST',
      body: JSON.stringify({
        recipients: phones.map((phone) => ({ phone, params: [] })),
        template_name: 'promo',
      }),
    })
  );
  const body = await res.json();
  return {
    sentTo: h.sendTemplateMessage.mock.calls.map(([args]) => args.to),
    body,
  };
}

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'user' });
  h.db = db;
  db.rawInsert('whatsapp_config', {
    account_id: 'acc',
    phone_number_id: 'pn-1',
    access_token: 'token',
  });
  template('Marketing');
  h.sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.1' });
});

describe('POST /api/whatsapp/broadcast — contacts who asked us to stop', () => {
  it('are left out, however their number is written, and reported', async () => {
    contact('+39 333 1111111', 'message');
    contact('+39 333 2222222');
    const { sentTo, body } = await broadcast('393331111111', '+393332222222');
    expect(sentTo).toEqual(['393332222222']);
    expect(body).toMatchObject({ sent: 1, failed: 1 });
    expect(body.results[0]).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/asked not to be written to/),
    });
  });

  it('only in WhatsApp still get what is not marketing', async () => {
    contact('+39 333 1111111', 'whatsapp');
    expect((await broadcast('+393331111111')).sentTo).toEqual([]);
    template('Utility');
    expect((await broadcast('+393331111111')).sentTo).toEqual(['393331111111']);
  });

  it('of another account do not count', async () => {
    contact('+39 333 1111111', 'message', 'other');
    expect((await broadcast('+393331111111')).sentTo).toEqual(['393331111111']);
  });

  it('are never written to because the check failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.from.bind(db);
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      if (table === 'contacts') throw new Error('database down');
      return from(table);
    });
    expect((await broadcast('+393331111111')).sentTo).toEqual([]);
  });
});
