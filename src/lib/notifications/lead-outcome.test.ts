import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import { notifyLeadOutcome } from './lead-outcome';

let db: FakeLeadDb;
const notify = () =>
  notifyLeadOutcome(db as unknown as SupabaseClient, {
    accountId: 'acc',
    conversationId: 'conv',
    contactId: 'ct',
    alert: 'lead_qualified',
  });

beforeEach(() => {
  sendPushToUsers.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('contacts', {
    id: 'ct',
    account_id: 'acc',
    name: 'Marco',
    phone: '39333',
  });
  db.rawInsert('conversations', { id: 'conv', assigned_agent_id: null });
  for (const [user_id, account_role] of [
    ['owner', 'owner'],
    ['admin', 'admin'],
    ['agent', 'agent'],
  ]) {
    db.rawInsert('profiles', { account_id: 'acc', user_id, account_role });
  }
});

describe('notifyLeadOutcome', () => {
  it('alerts owners and admins when nobody has the chat', async () => {
    await notify();
    expect(db.tables.notifications.map((n) => n.user_id)).toEqual([
      'owner',
      'admin',
    ]);
    expect(db.tables.notifications[0]).toMatchObject({
      type: 'lead_qualified',
      conversation_id: 'conv',
      contact_id: 'ct',
      body: 'Marco',
    });
    expect(sendPushToUsers).toHaveBeenCalledWith({
      accountId: 'acc',
      userIds: ['owner', 'admin'],
      kind: 'lead_qualified',
    });
  });

  it('only pushes to the agent it was assigned to: the assignment already notified them', async () => {
    db.tables.conversations[0].assigned_agent_id = 'agent';
    await notify();
    expect(db.tables.notifications).toHaveLength(0);
    expect(sendPushToUsers).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: ['agent'] })
    );
  });

  it('reports an alert that could not be written, for the caller to retry', async () => {
    db.failInserts.notifications = 1;
    await expect(notify()).rejects.toBeTruthy();
    expect(sendPushToUsers).not.toHaveBeenCalled();
    await notify();
    expect(db.tables.notifications).toHaveLength(2);
  });

  it('does not repeat the alert for a push that fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    sendPushToUsers.mockRejectedValue(new Error('push'));
    await expect(notify()).resolves.toBeUndefined();
    log.mockRestore();
  });
});
