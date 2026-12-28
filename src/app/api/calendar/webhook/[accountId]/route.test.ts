import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  db: null as unknown,
  applyCalendarEvent: vi.fn(),
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/calendar/webhook', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyCalendarEvent: h.applyCalendarEvent,
}));

import { encrypt } from '@/lib/whatsapp/encryption';
import { POST } from './route';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const SECRET = 'typed-in-cal-com';
const event = JSON.stringify({
  triggerEvent: 'BOOKING_CREATED',
  payload: { uid: 'u1', startTime: '2026-12-29T11:30:00Z' },
});
let db: FakeLeadDb;

function post(
  body: string,
  { secret = SECRET, accountId = ACCOUNT }: Record<string, string> = {}
) {
  const signature = createHmac('sha256', secret).update(body).digest('hex');
  return POST(
    new Request('http://t', {
      method: 'POST',
      body,
      headers: { 'x-cal-signature-256': signature },
    }),
    { params: Promise.resolve({ accountId }) }
  );
}

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'a'.repeat(64));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.applyCalendarEvent.mockReset();
  db = new FakeLeadDb({ accountId: ACCOUNT, ownerId: 'owner' });
  db.tables.accounts[0].calendar_secret = encrypt(SECRET);
  h.db = db;
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/calendar/webhook/[accountId]', () => {
  it('applies a signed event to its account', async () => {
    expect((await post(event)).status).toBe(200);
    expect(h.applyCalendarEvent).toHaveBeenCalledWith(
      db,
      ACCOUNT,
      expect.objectContaining({ uid: 'u1', status: 'booked' })
    );
  });

  it('answers the test that Cal.com sends, and does nothing', async () => {
    expect((await post('{"triggerEvent":"PING"}')).status).toBe(200);
    expect(h.applyCalendarEvent).not.toHaveBeenCalled();
  });

  it('refuses everything else', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    expect((await post(event, { secret: 'guess' })).status).toBe(401);
    expect((await post(event, { accountId: other })).status).toBe(401);
    expect((await post(event, { accountId: 'x' })).status).toBe(401);
    expect((await post('not json')).status).toBe(400);
    expect((await post('x'.repeat(300_000))).status).toBe(413);
    db.tables.accounts[0].calendar_secret = null;
    expect((await post(event)).status).toBe(401);
    expect(h.applyCalendarEvent).not.toHaveBeenCalled();
  });

  it('asks for the event again when it could not be written', async () => {
    h.applyCalendarEvent.mockRejectedValue(new Error('down'));
    expect((await post(event)).status).toBe(503);
  });
});
