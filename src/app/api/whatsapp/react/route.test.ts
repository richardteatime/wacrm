import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const rows: Record<string, unknown> = {};
  const from = (table: string) => {
    const query: Record<string, unknown> = {};
    query.select = query.eq = () => query;
    query.single = query.maybeSingle = async () => ({
      data: rows[table],
      error: null,
    });
    return query;
  };
  return {
    rows,
    db: { from },
    sendReactionMessage: vi.fn(),
    setBusinessReaction: vi.fn(),
  };
});
vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    supabase: h.db,
    accountId: 'acc',
    userId: 'sara',
  }),
  toErrorResponse: (err: unknown) => {
    throw err;
  },
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'token' }));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendReactionMessage: h.sendReactionMessage,
}));
vi.mock('@/lib/inbox/business-reaction', () => ({
  setBusinessReaction: h.setBusinessReaction,
  removeBusinessReaction: vi.fn(),
}));

import { POST } from './route';

const STOP_AT = '2026-12-28T10:00:00.000Z';
const react = () =>
  POST(
    new Request('http://localhost/api/whatsapp/react', {
      method: 'POST',
      body: JSON.stringify({ message_id: 'm', emoji: '👍' }),
    })
  );

beforeEach(() => {
  h.sendReactionMessage.mockReset().mockResolvedValue({ messageId: 'w' });
  h.setBusinessReaction.mockReset().mockResolvedValue(null);
  Object.assign(h.rows, {
    messages: { id: 'm', message_id: 'wamid.1', conversation_id: 'conv' },
    conversations: {
      id: 'conv',
      account_id: 'acc',
      last_inbound_at: STOP_AT,
      contact: {
        phone: '393331234567',
        wa_user_id: null,
        opted_out_at: STOP_AT,
        opted_out_via: 'message',
      },
    },
    whatsapp_config: { phone_number_id: '1', access_token: 'x' },
  });
});

describe('a reaction to somebody who wrote STOP', () => {
  it('is not sent', async () => {
    const res = await react();
    expect(res.status).toBe(403);
    expect(h.sendReactionMessage).not.toHaveBeenCalled();
    expect(h.setBusinessReaction).not.toHaveBeenCalled();
  });

  it('is sent once they have written again', async () => {
    Object.assign(h.rows.conversations as object, {
      last_inbound_at: '2026-12-28T11:00:00.000Z',
    });
    expect((await react()).status).toBe(200);
    expect(h.sendReactionMessage).toHaveBeenCalledWith(
      expect.objectContaining({ to: '393331234567', emoji: '👍' })
    );
  });
});
