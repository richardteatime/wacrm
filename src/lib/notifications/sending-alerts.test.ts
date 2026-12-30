import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import { AiError } from '@/lib/ai/types';
import {
  notifyAiStopped,
  notifyDailyLimit,
  notifyNoAnswer,
  notifyNotDelivered,
  notifyWroteAgain,
} from './sending-alerts';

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

describe('someone who writes where no bot answers any more', () => {
  const write = (text = 'ci sei?') =>
    notifyNoAnswer(client(), {
      accountId: 'acc',
      conversationId: 'conv',
      contactId: 'ct',
      text,
    });
  const say = (sender_type: string, minutesAgo: number) =>
    db.rawInsert('messages', {
      conversation_id: 'conv',
      sender_type,
      created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
  /** What a real row looks like before anybody opens it. */
  const unread = () => {
    for (const n of db.tables.notifications) n.read_at ??= null;
  };

  it('is announced with their words, once until somebody looks', async () => {
    say('bot', 10);
    await write('ciao,\n  ho perso il lavoro ' + 'e '.repeat(60));
    unread();
    await write();
    expect(told()).toEqual(['owner', 'admin']);
    const { type, body, conversation_id } = db.tables.notifications[0];
    expect({ type, conversation_id }).toEqual({
      type: 'lead_wrote_again',
      conversation_id: 'conv',
    });
    expect(body).toMatch(/^Marco · ciao, ho perso il lavoro e e .{0,80}…$/);

    // One of them has read it, and nobody has answered.
    db.tables.notifications[0].read_at = new Date().toISOString();
    await write();
    expect(told()).toEqual(['owner', 'admin', 'owner']);
  });

  it('is news again once we have written back', async () => {
    await write();
    unread();
    db.tables.notifications.forEach((n) => {
      n.created_at = new Date(Date.now() - 60 * 60_000).toISOString();
    });
    say('agent', 20);
    await write();
    expect(told()).toHaveLength(4);
  });

  it('is no news while somebody is chatting with them', async () => {
    say('agent', 5);
    await write();
    expect(told()).toEqual([]);
  });

  it.each(['lead_qualified', 'appointment_booked', 'conversation_assigned'])(
    'is nothing new to who has yet to open the chat: %s',
    async (type) => {
      db.tables.conversations[0].assigned_agent_id = 'agent';
      db.rawInsert('notifications', {
        user_id: 'agent',
        conversation_id: 'conv',
        type,
        read_at: null,
      });
      await write();
      expect(told()).toEqual(['agent']);
      expect(sendPushToUsers).not.toHaveBeenCalled();
    }
  );
});

describe('a message that WhatsApp did not deliver', () => {
  const bounced = (over: Record<string, unknown> = {}) =>
    db.rawInsert('messages', {
      conversation_id: 'conv',
      sender_type: 'bot',
      status: 'failed',
      error_code: 131026,
      conversation: { contact_id: 'ct' },
      ...over,
    }).id as string;
  const notify = (...messageIds: string[]) =>
    notifyNotDelivered(client(), { accountId: 'acc', messageIds });

  it('is announced when a bot wrote it, once for each answer', async () => {
    const answer = [bounced(), bounced()];
    await notify(answer[0]);
    for (const n of db.tables.notifications) n.read_at ??= null;
    await notify(answer[1]);
    expect(told()).toEqual(['owner', 'admin']);
    expect(db.tables.notifications[0]).toMatchObject({
      type: 'lead_needs_human',
      conversation_id: 'conv',
      body: 'Marco · a message from the bot did not arrive',
    });
  });

  it.each([
    ['a person wrote it and can see it', { sender_type: 'agent' }],
    ['it did arrive', { status: 'read' }],
    ['they want no marketing', { error_code: 131050 }],
  ])('is not when %s', async (_name, over) => {
    await notify(bounced(over));
    await notify();
    expect(told()).toEqual([]);
  });
});

describe('an AI provider that turns us away', () => {
  const stop = (code: string) =>
    notifyAiStopped(client(), 'acc', new AiError('x', { code }));

  it.each(['invalid_key', 'out_of_credit'])(
    'is announced to owners and admins for %s',
    async (code) => {
      await stop(code);
      await stop(code);
      expect(told()).toEqual(['owner', 'admin']);
      expect(db.tables.notifications[0].type).toBe('ai_stopped');
    }
  );

  it('is announced again while it lasts', async () => {
    await stop('out_of_credit');
    const sevenHoursAgo = new Date(Date.now() - 7 * 3_600_000).toISOString();
    db.tables.notifications.forEach((n) => (n.created_at = sevenHoursAgo));
    await stop('out_of_credit');
    expect(told()).toHaveLength(4);
  });

  it('is not for what passes by itself, or is not about the AI', async () => {
    await stop('rate_limited');
    await stop('timeout');
    await notifyAiStopped(client(), 'acc', new Error('db'));
    await notifyAiStopped(client(), 'acc', null);
    expect(told()).toEqual([]);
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
