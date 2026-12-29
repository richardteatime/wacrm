import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  tasks: [] as (() => Promise<void>)[],
  engineSendText: vi.fn(),
}));
vi.mock('next/server', () => ({
  after: (task: () => Promise<void>) => h.tasks.push(task),
}));
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: h.engineSendText }));
vi.mock('@/lib/push/send', () => ({ sendPushToUsers: vi.fn() }));

import { cancelOffer } from './cancel-offer';
import { findOffer } from './offer-page';
import type { Offer } from './offers';
import { aClient, anOffer, CLIENT, CONTACT, SETTINGS } from './testing/samples';
import { CLIENT_TAG } from './write-offers';

const NOW = '2026-12-29T23:30:00.000Z';
const STATEMENT =
  'I, Marta Bianchi, withdraw from the contract of offer 2026-007 (Shop), signed on December 28, 2026.';
const SIGNED: Partial<Offer> = {
  signed_at: '2026-12-28T12:00:00.000Z',
  signature: {
    name: 'Marta Bianchi',
    contract: 'What was signed',
    hash: '',
    ip: '',
    user_agent: '',
    withdraw_until: '2027-01-11',
  },
};

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;
const offer = () => db.tables.offers[0] as unknown as Offer;
const change = (over: object) => Object.assign(offer(), over);
const chat = () => db.tables.conversations[0];
const told = () => db.tables.notifications.map(({ type }) => type);
const find = async () => (await findOffer(client(), 'the-link'))!;

/** They confirm, and what comes after the answer is done as well. */
async function cancel(replyTo: unknown = 'marta@example.test') {
  await cancelOffer(client(), await find(), {
    replyTo,
    ip: '10.0.0.1',
    userAgent: 'A phone',
  });
  await Promise.all(h.tasks.splice(0).map((task) => task()));
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(NOW) });
  h.tasks.length = 0;
  h.engineSendText.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('profiles', {
    account_id: 'acc',
    user_id: 'owner',
    account_role: 'owner',
  });
  db.rawInsert('contacts', { id: CONTACT, account_id: 'acc', name: 'Marta' });
  db.rawInsert('conversations', {
    id: 'chat',
    account_id: 'acc',
    user_id: 'owner',
    contact_id: CONTACT,
    last_inbound_at: '2026-12-29T20:00:00.000Z',
    contact: { phone: '393331112222' },
  });
  db.rawInsert('sales_settings', { account_id: 'acc', ...SETTINGS });
  db.rawInsert('offers', {
    ...anOffer(SIGNED),
    account: { name: 'The Shop', time_zone: 'Europe/Rome' },
    clients: [],
  });
  return () => vi.useRealTimers();
});

describe('withdrawing from the contract', () => {
  it('is kept word for word, and told to the team', async () => {
    await cancel('  marta@example.test ');
    expect(offer()).toMatchObject({
      cancelled_at: NOW,
      cancellation: {
        statement: STATEMENT,
        reply_to: 'marta@example.test',
        ip: '10.0.0.1',
        user_agent: 'A phone',
      },
    });
    expect(told()).toEqual(['offer_cancelled']);
    expect((await find()).view).toMatchObject({
      status: 'cancelled',
      withdrawal: null,
      cancelled: {
        statement: STATEMENT,
        at: expect.stringContaining('December 30, 2026'),
        reply_to: 'marta@example.test',
      },
      // Still theirs to keep.
      signed: { contract: 'What was signed' },
    });
  });

  it('happens once, however often they say it', async () => {
    const both = await Promise.all([find(), find()]);
    const request = { replyTo: '333 1112222', ip: '', userAgent: '' };
    for (const found of both) await cancelOffer(client(), found, request);
    vi.setSystemTime('2026-12-30T10:00:00.000Z');
    await cancel('another@example.test');
    expect(offer().cancelled_at).toBe(NOW);
    expect(offer().cancellation?.reply_to).toBe('333 1112222');
    expect(told()).toEqual(['offer_cancelled']);
    expect(h.engineSendText).toHaveBeenCalledTimes(1);
  });

  it('is for whoever has paid as well, also when their contact is gone', async () => {
    change({ contact_id: null, clients: [{ id: CLIENT, name: 'Marta' }] });
    await cancel();
    expect(offer().cancelled_at).toBe(NOW);
    expect(db.tables.notifications[0]).toMatchObject({
      type: 'offer_cancelled',
      client_id: CLIENT,
    });
    expect(h.engineSendText).not.toHaveBeenCalled();
  });

  it('is still theirs after we have taken the offer back', async () => {
    change({ withdrawn_at: '2026-12-29T12:00:00.000Z' });
    await cancel();
    expect((await find()).view.status).toBe('cancelled');
    expect(told()).toEqual(['offer_cancelled']);
  });

  it('takes the tag of the clients off, unless they are one with another offer', async () => {
    const tag_id = '55555555-5555-4555-8555-555555555555';
    db.rawInsert('tags', { id: tag_id, account_id: 'acc', name: CLIENT_TAG });
    db.rawInsert('contact_tags', { contact_id: CONTACT, tag_id });
    db.rawInsert('clients', { ...aClient({ status: 'cancelled' }) });
    db.rawInsert('clients', { ...aClient({ id: 'another' }) });
    await cancel();
    expect(db.tables.contact_tags).toHaveLength(1);
    change({ cancelled_at: null, cancellation: null });
    db.tables.clients.pop();
    await cancel();
    expect(db.tables.contact_tags).toEqual([]);
  });

  it('says that it is too late, and since when', async () => {
    vi.setSystemTime('2027-01-11T22:59:00.000Z');
    expect((await find()).view.withdrawal).not.toBeNull();
    vi.setSystemTime('2027-01-11T23:00:00.000Z');
    await expect(cancel()).rejects.toMatchObject({
      key: 'withdrawalOver',
      values: { day: 'January 11, 2027' },
      status: 409,
    });
    expect(offer().cancelled_at).toBeNull();
  });

  it.each([
    ['nothing signed', { signed_at: null, signature: null }],
    [
      'no right to it',
      { signature: { ...SIGNED.signature, withdraw_until: null } },
    ],
  ])('cannot be done with %s', async (_name, over) => {
    change(over);
    await expect(cancel()).rejects.toMatchObject({ key: 'offerClosed' });
    expect(told()).toEqual([]);
  });

  it.each([undefined, ' ', 'Marta', '@', '333 111', true])(
    'needs to know where the receipt goes, and not %j',
    async (replyTo) => {
      await expect(cancel(replyTo ?? null)).rejects.toMatchObject({
        key: 'replyTo',
      });
      expect(offer().cancelled_at).toBeNull();
    }
  );
});

describe('the receipt', () => {
  it.each(['+39 333 111 2222', '0039 333 1112222', '333.1112222'])(
    'goes in the chat, and that is that for %s',
    async (replyTo) => {
      await cancel(replyTo);
      expect(h.engineSendText).toHaveBeenCalledWith({
        accountId: 'acc',
        userId: 'owner',
        conversationId: 'chat',
        contactId: CONTACT,
        text: expect.stringContaining(STATEMENT),
      });
      expect(offer().receipt_sent_at).toBe(NOW);
    }
  );

  it.each(['marta@example.test', '333 9998888', '393331112222@example.test'])(
    'is still to be sent to %s',
    async (replyTo) => {
      await cancel(replyTo);
      expect(h.engineSendText).toHaveBeenCalledTimes(1);
      expect(offer().receipt_sent_at).toBeNull();
    }
  );

  it('waits for us where WhatsApp takes only templates', async () => {
    chat().last_inbound_at = '2026-12-28T20:00:00.000Z';
    await cancel('333 1112222');
    expect(h.engineSendText).not.toHaveBeenCalled();
    expect(offer()).toMatchObject({ cancelled_at: NOW, receipt_sent_at: null });
  });

  it('is still to be sent when WhatsApp refuses it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.engineSendText.mockRejectedValue(new Error('no'));
    await cancel('333 1112222');
    expect(offer()).toMatchObject({ cancelled_at: NOW, receipt_sent_at: null });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
