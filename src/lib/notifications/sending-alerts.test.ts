import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import { notifyDailyLimit, notifyWroteAgain } from './sending-alerts';

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;
const told = () => db.tables.notifications.map((n) => n.user_id);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sendPushToUsers.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('contacts', { id: 'ct', account_id: 'acc', name: 'Marco' });
  db.rawInsert('conversations', {
    id: 'conv',
    account_id: 'acc',
    contact_id: 'ct',
    assigned_agent_id: null,
  });
  for (const role of ['owner', 'admin', 'agent']) {
    db.rawInsert('profiles', {
      account_id: 'acc',
      user_id: role,
      account_role: role,
    });
  }
});

describe('someone who wrote again after a STOP', () => {
  const notify = (since = '2026-01-01T00:00:00.000Z') =>
    notifyWroteAgain(client(), {
      accountId: 'acc',
      conversationId: 'conv',
      contactId: 'ct',
      since,
    });

  it('is announced to owners and admins, once per STOP', async () => {
    await notify();
    await notify();
    expect(told()).toEqual(['owner', 'admin']);
    expect(db.tables.notifications[0]).toMatchObject({
      type: 'opted_out_wrote_again',
      conversation_id: 'conv',
      contact_id: 'ct',
      body: 'Marco',
    });
    expect(sendPushToUsers).toHaveBeenCalledTimes(1);
    // They asked again later: the next message is news again.
    await notify(new Date(Date.now() + 1000).toISOString());
    expect(told()).toHaveLength(4);
  });

  it('is announced to whoever has the chat', async () => {
    db.tables.conversations[0].assigned_agent_id = 'agent';
    await notify();
    expect(told()).toEqual(['agent']);
  });

  it('never breaks the message it is about', async () => {
    db.failInserts.notifications = 1;
    await expect(notify()).resolves.toBeUndefined();
    sendPushToUsers.mockRejectedValue(new Error('push'));
    await expect(notify()).resolves.toBeUndefined();
  });
});

describe('the daily limit', () => {
  it('is announced once a day', async () => {
    await notifyDailyLimit(client(), 'acc', '2026-12-28');
    await notifyDailyLimit(client(), 'acc', '2026-12-28');
    expect(told()).toEqual(['owner', 'admin']);
    await notifyDailyLimit(client(), 'acc', '2026-12-29');
    expect(told()).toHaveLength(4);
    expect(sendPushToUsers).toHaveBeenLastCalledWith({
      accountId: 'acc',
      userIds: ['owner', 'admin'],
      kind: 'daily_limit_reached',
    });
  });
});
