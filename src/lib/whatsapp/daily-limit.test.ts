import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const notifyDailyLimit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/notifications/sending-alerts', () => ({ notifyDailyLimit }));

import { assertUnderDailyLimit } from './daily-limit';
import { NotYetError } from './sending-rules';

const at = (iso: string) => new Date(iso);

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;

beforeEach(() => {
  notifyDailyLimit.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
});

describe('the daily limit', () => {
  const noon = at('2026-12-28T11:00:00Z');
  function sent(createdAt: string, over = {}) {
    db.rawInsert('messages', {
      sender_type: 'bot',
      content_type: 'template',
      created_at: createdAt,
      conversations: { account_id: 'acc' },
      ...over,
    });
  }

  it('is not even counted when there is none', async () => {
    sent('2026-12-28T10:00:00.000Z');
    await expect(
      assertUnderDailyLimit(client(), 'acc', noon)
    ).resolves.toBeUndefined();
  });

  it("counts today's automatic templates of this account only", async () => {
    db.tables.accounts[0].daily_template_cap = 2;
    sent('2026-12-28T10:00:00.000Z');
    // 23:59 of yesterday in Rome, a person's, a text, someone else's.
    sent('2026-12-27T22:59:00.000Z');
    sent('2026-12-28T10:00:00.000Z', { sender_type: 'agent' });
    sent('2026-12-28T10:00:00.000Z', { content_type: 'text' });
    sent('2026-12-28T10:00:00.000Z', { conversations: { account_id: 'b' } });
    await expect(
      assertUnderDailyLimit(client(), 'acc', noon)
    ).resolves.toBeUndefined();
    expect(notifyDailyLimit).not.toHaveBeenCalled();

    // 00:01 of today in Rome.
    sent('2026-12-27T23:01:00.000Z');
    const refusal = await assertUnderDailyLimit(client(), 'acc', noon).catch(
      (err) => err
    );
    expect(refusal).toBeInstanceOf(NotYetError);
    expect(refusal.until).toEqual(at('2026-12-29T07:30:00Z'));
    expect(notifyDailyLimit).toHaveBeenCalledWith(db, 'acc', '2026-12-28');
  });
});
