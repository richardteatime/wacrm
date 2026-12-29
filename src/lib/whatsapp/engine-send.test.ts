import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  notifyNotDelivered: vi.fn(),
  applyPendingMessageStatuses: vi.fn(),
}));
vi.mock('@/lib/notifications/sending-alerts', () => ({
  notifyDailyLimit: vi.fn(),
  notifyNotDelivered: h.notifyNotDelivered,
}));
vi.mock('./message-status-sync', () => ({
  applyPendingMessageStatuses: h.applyPendingMessageStatuses,
}));

import { persistBotMessage, resolveEngineRecipient } from './engine-send';
import { OptedOutError } from './opt-out';
import { NotYetError } from './sending-rules';

let db: FakeLeadDb;
const contact = () => db.tables.contacts[0];

type Args = Parameters<typeof resolveEngineRecipient>[1];
const recipient = (over: Partial<Args> = {}) =>
  resolveEngineRecipient(db as unknown as SupabaseClient, {
    accountId: 'acc',
    conversationId: 'conv',
    contactId: 'ct',
    ...over,
  });

const MARKETING = { template: { category: 'Marketing' } };
const REMINDER = { template: { category: 'Utility' } };

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('contacts', {
    id: 'ct',
    account_id: 'acc',
    phone: '+39 333 1234567',
  });
  db.rawInsert('conversations', { id: 'conv', account_id: 'acc' });
});

describe('resolveEngineRecipient — a contact who asked us to stop', () => {
  beforeEach(() => {
    Object.assign(contact(), {
      opted_out_at: '2026-12-28T10:00:00Z',
      opted_out_via: 'message',
    });
  });

  it('gets no automatic message of any kind', async () => {
    await expect(recipient()).rejects.toThrow(OptedOutError);
    await expect(recipient(MARKETING)).rejects.toThrow(OptedOutError);
    await expect(recipient(REMINDER)).rejects.toThrow(OptedOutError);
  });

  it('except the goodbye', async () => {
    await expect(recipient({ goodbye: true })).resolves.toMatchObject({
      sendTarget: { target: '393331234567' },
    });
  });

  it('only in WhatsApp still gets replies and reminders', async () => {
    contact().opted_out_via = 'whatsapp';
    await expect(recipient()).resolves.toBeDefined();
    await expect(recipient(REMINDER)).resolves.toBeDefined();
    await expect(recipient(MARKETING)).rejects.toThrow(OptedOutError);
    // Nobody knows what a template missing from our copy is about.
    await expect(recipient({ template: {} })).rejects.toThrow(OptedOutError);
  });
});

describe('resolveEngineRecipient — the daily limit', () => {
  beforeEach(() => {
    db.tables.accounts[0].daily_template_cap = 1;
    db.rawInsert('messages', {
      sender_type: 'bot',
      content_type: 'template',
      conversations: { account_id: 'acc' },
    });
  });

  it('holds back templates, not replies', async () => {
    await expect(recipient(REMINDER)).rejects.toThrow(NotYetError);
    await expect(recipient()).resolves.toBeDefined();
  });

  it('is no reason to try a contact who opted out again tomorrow', async () => {
    Object.assign(contact(), {
      opted_out_at: '2026-12-28T10:00:00Z',
      opted_out_via: 'team',
    });
    await expect(recipient(REMINDER)).rejects.toThrow(OptedOutError);
  });
});

describe('persistBotMessage', () => {
  it('catches up with what WhatsApp said of it meanwhile', async () => {
    h.applyPendingMessageStatuses.mockResolvedValue([{ id: 'm1' }]);
    await persistBotMessage(db as unknown as SupabaseClient, {
      accountId: 'acc',
      conversationId: 'conv',
      row: { message_id: 'wamid.1', content_text: 'Ciao' },
      lastMessageText: 'Ciao',
    });
    expect(db.tables.messages).toMatchObject([
      { conversation_id: 'conv', sender_type: 'bot', content_text: 'Ciao' },
    ]);
    expect(h.applyPendingMessageStatuses).toHaveBeenCalledWith(
      db,
      'acc',
      'wamid.1'
    );
    expect(h.notifyNotDelivered).toHaveBeenCalledWith(db, {
      accountId: 'acc',
      messageIds: ['m1'],
    });
    expect(db.tables.conversations[0].last_message_text).toBe('Ciao');
  });
});
