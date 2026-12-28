import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  db: null as unknown,
  requireRole: vi.fn(),
  planMissedCall: vi.fn(),
  reportMissedCall: vi.fn(),
}));
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  toErrorResponse: () => Response.json({}, { status: 500 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/ai/lead-agent/missed-call', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  planMissedCall: h.planMissedCall,
  reportMissedCall: h.reportMissedCall,
}));

import { GET, POST } from './route';

const ID = '11111111-1111-4111-8111-111111111111';
const CALL = {
  id: ID,
  accountId: 'acc',
  contactId: 'ct',
  start: '2026-12-20T11:30:00.000Z',
};
let db: FakeLeadDb;
const call = (method: typeof GET, id = ID) =>
  method(new Request('http://t'), { params: Promise.resolve({ id }) });

beforeEach(() => {
  h.db = db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  h.requireRole.mockReset().mockResolvedValue({ accountId: 'acc' });
  h.planMissedCall.mockReset().mockResolvedValue({ by: 'agent', at: null });
  h.reportMissedCall.mockReset();
  db.rawInsert('appointments', {
    id: ID,
    account_id: 'acc',
    contact_id: 'ct',
    starts_at: CALL.start,
    status: 'booked',
  });
});

describe('/api/appointments/[id]/missed', () => {
  it('says what would happen, and does nothing yet', async () => {
    const res = await call(GET);
    expect(h.requireRole).toHaveBeenCalledWith('agent');
    expect(await res.json()).toEqual({ by: 'agent', at: null });
    expect(h.planMissedCall).toHaveBeenCalledWith(db, CALL);
    expect(h.reportMissedCall).not.toHaveBeenCalled();
  });

  it('marks the call', async () => {
    expect((await call(POST)).status).toBe(200);
    expect(h.reportMissedCall).toHaveBeenCalledExactlyOnceWith(db, CALL);
  });

  it('answers 404 for a call that cannot be marked', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    for (const method of [GET, POST]) {
      expect((await call(method, other)).status).toBe(404);
      expect((await call(method, 'x')).status).toBe(404);
    }
    db.tables.appointments[0].account_id = 'another';
    expect((await call(POST)).status).toBe(404);
    expect(h.reportMissedCall).not.toHaveBeenCalled();
  });

  it('is not for who may only look', async () => {
    h.requireRole.mockRejectedValue(new Error('forbidden'));
    expect((await call(POST)).status).toBe(500);
    expect(h.reportMissedCall).not.toHaveBeenCalled();
  });
});
