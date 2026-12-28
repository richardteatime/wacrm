import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  engineSendText: vi.fn(),
  applyLeadOutcome: vi.fn(),
  notifyWroteAgain: vi.fn(),
}));
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: h.engineSendText }));
vi.mock('@/lib/ai/lead-agent/outcome', () => ({
  applyLeadOutcome: h.applyLeadOutcome,
}));
vi.mock('@/lib/notifications/sending-alerts', () => ({
  notifyWroteAgain: h.notifyWroteAgain,
}));

import {
  applyInboundOptOut,
  applyMarketingPreference,
  type InboundMessage,
} from './opt-out-inbound';

const AT = '2026-12-28T10:00:00.000Z';
let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;
const contact = () => db.tables.contacts[0];
const conversation = () => db.tables.conversations[0];

const receive = (text: string | null, over: Partial<InboundMessage> = {}) =>
  applyInboundOptOut(client(), {
    accountId: 'acc',
    userId: 'owner',
    conversationId: 'conv',
    contact: contact() as unknown as InboundMessage['contact'],
    text,
    isTap: false,
    receivedAt: AT,
    ...over,
  });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const mock of Object.values(h)) mock.mockReset();
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'w' });
  h.applyLeadOutcome.mockResolvedValue(undefined);
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('contacts', { id: 'ct', account_id: 'acc', phone: '39333' });
  db.rawInsert('conversations', {
    id: 'conv',
    account_id: 'acc',
    status: 'open',
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
  });
});

describe('a STOP', () => {
  it('marks the contact at the time of the message and closes the chat', async () => {
    expect(await receive('STOP')).toBe(true);
    expect(contact()).toMatchObject({
      opted_out_at: AT,
      opted_out_via: 'message',
    });
    expect(conversation().status).toBe('closed');
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(h.notifyWroteAgain).not.toHaveBeenCalled();
  });

  it('leaves the chat open for whoever has it, and lets them know', async () => {
    conversation().assigned_agent_id = 'agent';
    await receive('STOP');
    expect(conversation().status).toBe('open');
    // The inbox reads the contact again when the chat moves.
    expect(conversation().updated_at).toBeTruthy();
  });

  it('ends the flow the contact was in, and no other', async () => {
    db.rawInsert('flow_runs', {
      account_id: 'acc',
      contact_id: 'ct',
      status: 'active',
    });
    db.rawInsert('flow_runs', {
      account_id: 'acc',
      contact_id: 'other',
      status: 'active',
    });
    await receive('non scrivetemi più');
    expect(db.tables.flow_runs.map((run) => run.status)).toEqual([
      'cancelled',
      'active',
    ]);
    expect(db.tables.flow_runs[0].end_reason).toBe('opted_out');
  });

  it('gets one goodbye, when the account has one', async () => {
    db.tables.accounts[0].opt_out_reply = '  Va bene, non ti scrivo più. ';
    await receive('STOP');
    await receive('STOP');
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
    expect(h.engineSendText).toHaveBeenCalledWith({
      accountId: 'acc',
      userId: 'owner',
      conversationId: 'conv',
      contactId: 'ct',
      text: 'Va bene, non ti scrivo più.',
      goodbye: true,
    });
  });

  it('gives the lead agent the same end as when it understands by itself', async () => {
    db.tables.ai_configs = [
      {
        account_id: 'acc',
        is_active: true,
        auto_reply_enabled: true,
        auto_reply_mode: 'qualify',
      },
    ];
    await receive('STOP');
    expect(db.tables.ai_lead_states[0]).toMatchObject({
      conversation_id: 'conv',
      outcome: 'opted_out',
    });
    expect(conversation().ai_autoreply_disabled).toBe(true);
    expect(h.applyLeadOutcome).toHaveBeenCalledWith(db, {
      accountId: 'acc',
      conversationId: 'conv',
      contactId: 'ct',
      outcome: 'opted_out',
    });
  });

  it('leaves no trace of the lead agent where it does not run', async () => {
    db.tables.ai_configs = [
      {
        account_id: 'acc',
        is_active: true,
        auto_reply_enabled: true,
        auto_reply_mode: 'answer',
      },
    ];
    await receive('STOP');
    expect(db.tables.ai_lead_states).toHaveLength(0);
    expect(h.applyLeadOutcome).not.toHaveBeenCalled();
  });

  it('is kept even when everything around it fails', async () => {
    db.tables.accounts[0].opt_out_reply = 'Ciao';
    h.engineSendText.mockRejectedValue(new Error('meta down'));
    db.tables.ai_configs = [
      {
        account_id: 'acc',
        is_active: true,
        auto_reply_enabled: true,
        auto_reply_mode: 'qualify',
      },
    ];
    h.applyLeadOutcome.mockRejectedValue(new Error('no tag'));
    expect(await receive('STOP')).toBe(true);
    expect(contact().opted_out_via).toBe('message');
    expect(conversation().status).toBe('closed');
  });

  it('is written again after a dropped connection', async () => {
    vi.useFakeTimers();
    try {
      const from = db.from.bind(db);
      let drops = 2;
      vi.spyOn(db, 'from').mockImplementation((table) => {
        if (table === 'contacts' && drops-- > 0) throw new Error('reset');
        return from(table);
      });
      const done = receive('STOP');
      await vi.runAllTimersAsync();
      expect(await done).toBe(true);
      expect(contact().opted_out_at).toBe(AT);
    } finally {
      vi.useRealTimers();
    }
  });

  it('that cannot be written is still not answered by a bot, and is loud in the logs', async () => {
    vi.useFakeTimers();
    try {
      const from = db.from.bind(db);
      vi.spyOn(db, 'from').mockImplementation((table) => {
        if (table === 'contacts') throw new Error('down');
        return from(table);
      });
      const done = receive('STOP', { contact: { id: 'ct' } });
      await vi.runAllTimersAsync();
      expect(await done).toBe(true);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('NOT RECORDED'),
        'ct',
        expect.anything()
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a word that may or may not be a STOP', () => {
  const template = (over = {}) =>
    db.rawInsert('messages', {
      conversation_id: 'conv',
      sender_type: 'bot',
      content_type: 'template',
      template_name: 'promo',
      created_at: '2026-12-27T10:00:00.000Z',
      ...over,
    });
  const campaign = (sentAt: string, name = 'promo') =>
    db.rawInsert('broadcast_recipients', {
      contact_id: 'ct',
      sent_at: sentAt,
      broadcasts: { account_id: 'acc', template_name: name },
    });
  const category = (value: string) =>
    db.rawInsert('message_templates', {
      account_id: 'acc',
      name: 'promo',
      category: value,
    });

  it('is an ordinary word in a conversation', async () => {
    template();
    template({
      content_type: 'text',
      template_name: null,
      created_at: '2026-12-27T11:00:00.000Z',
    });
    expect(await receive('Annulla')).toBe(false);
    expect(contact().opted_out_at).toBeUndefined();
  });

  it('is a STOP when it answers a marketing template', async () => {
    category('Marketing');
    template();
    expect(await receive('Basta')).toBe(true);
    expect(contact().opted_out_via).toBe('message');
  });

  it('is a STOP when it answers a broadcast, which leaves no message in the chat', async () => {
    template({
      content_type: 'text',
      template_name: null,
      created_at: '2026-12-01T10:00:00.000Z',
    });
    campaign('2026-12-27T10:00:00.000Z');
    expect(await receive('Annulla')).toBe(true);
  });

  it('is not a STOP when we wrote something else after the broadcast', async () => {
    campaign('2026-12-01T10:00:00.000Z');
    template({ content_type: 'text', template_name: null });
    expect(await receive('Annulla')).toBe(false);
  });

  it('cancels an appointment, not our messages, under a reminder', async () => {
    category('Utility');
    template();
    expect(await receive('Annulla')).toBe(false);
  });

  it('on a button is about whatever the button is for', async () => {
    category('Marketing');
    template();
    expect(await receive('Annulla', { isTap: true })).toBe(false);
    expect(await receive('Interrompi promozioni', { isTap: true })).toBe(true);
  });

  it('is left to the bots when we cannot tell', async () => {
    const from = db.from.bind(db);
    vi.spyOn(db, 'from').mockImplementation((table) => {
      if (table === 'broadcast_recipients') throw new Error('down');
      return from(table);
    });
    expect(await receive('Annulla')).toBe(false);
  });
});

describe('writing again after a STOP', () => {
  beforeEach(() => {
    Object.assign(contact(), { opted_out_at: AT, opted_out_via: 'message' });
  });

  it('gets no bot, and tells people', async () => {
    const receivedAt = '2026-12-29T09:00:00.000Z';
    expect(await receive('Ciao, ho una domanda', { receivedAt })).toBe(true);
    expect(h.notifyWroteAgain).toHaveBeenCalledWith(db, {
      accountId: 'acc',
      conversationId: 'conv',
      contactId: 'ct',
      since: AT,
    });
  });

  it('counts for messages without text too', async () => {
    const receivedAt = '2026-12-29T09:00:00.000Z';
    expect(await receive(null, { receivedAt })).toBe(true);
    expect(h.notifyWroteAgain).toHaveBeenCalledTimes(1);
  });

  it('does not alert for a message older than the STOP, delivered late', async () => {
    const receivedAt = '2026-12-28T09:59:00.000Z';
    expect(await receive('ok', { receivedAt })).toBe(true);
    expect(h.notifyWroteAgain).not.toHaveBeenCalled();
  });

  it('lets bots answer someone who only refused marketing', async () => {
    contact().opted_out_via = 'whatsapp';
    const receivedAt = '2026-12-29T09:00:00.000Z';
    expect(await receive('Ciao', { receivedAt })).toBe(false);
  });
});

describe('marketing turned off in WhatsApp', () => {
  const choose = (wanted: boolean, over = {}) =>
    applyMarketingPreference(client(), {
      accountId: 'acc',
      phone: '39333',
      wanted,
      at: AT,
      ...over,
    });

  // `findExistingContact` compares normalised numbers.
  beforeEach(() => {
    Object.assign(contact(), {
      phone: '+39 333 1234567',
      phone_normalized: '393331234567',
      wa_user_id: 'IT.12345',
    });
  });

  it('is found by number or by user id, and comes back when they change their mind', async () => {
    await choose(false, { phone: '393331234567' });
    expect(contact()).toMatchObject({
      opted_out_at: AT,
      opted_out_via: 'whatsapp',
    });
    await choose(true, { phone: null, waUserId: 'IT.12345' });
    expect(contact().opted_out_at).toBeNull();
  });

  it('never lifts a STOP', async () => {
    Object.assign(contact(), { opted_out_at: AT, opted_out_via: 'message' });
    await choose(true, { phone: '393331234567' });
    expect(contact().opted_out_via).toBe('message');
  });

  it('ignores numbers we do not know', async () => {
    await choose(false, { phone: '390000000' });
    expect(contact().opted_out_at).toBeUndefined();
  });
});
