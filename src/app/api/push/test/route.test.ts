import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  role: 'admin',
  send: vi.fn(),
}));

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => {
    if (h.role !== 'admin') throw new Error('forbidden');
    return { accountId: 'account-1', userId: '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f' };
  },
  toErrorResponse: (error: Error) => Response.json({ error: error.message }, { status: 403 }),
}));
vi.mock('@/lib/push/send', () => ({ sendPushToUsers: h.send }));

import { POST } from './route';

const ADMIN_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';

function post(body: unknown) {
  return POST(new Request('https://crm.test/api/push/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  h.role = 'admin';
  h.send.mockReset().mockResolvedValue({ status: 'sent', attempted: 1, delivered: 1, removed: 0, failed: 0 });
});

describe('POST /api/push/test', () => {
  it('sends a generic test to the caller by default', async () => {
    const res = await post({});
    expect(res.status).toBe(200);
    expect(h.send).toHaveBeenCalledWith({ accountId: 'account-1', userIds: [ADMIN_ID], kind: 'lead_received' });
  });

  it('allows an admin to test another account member', async () => {
    const res = await post({ user_ids: [ADMIN_ID] });
    expect(res.status).toBe(200);
    expect(h.send).toHaveBeenCalledWith({ accountId: 'account-1', userIds: [ADMIN_ID], kind: 'lead_received' });
  });

  it('rejects invalid user ids without sending', async () => {
    const res = await post({ user_ids: ['not-a-uuid'] });
    expect(res.status).toBe(400);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('rejects non-admin callers', async () => {
    h.role = 'agent';
    const res = await post({});
    expect(res.status).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
  });
});
