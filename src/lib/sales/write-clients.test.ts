import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(),
}));

import type { Client } from './clients';
import {
  aClient,
  anOffer,
  CLIENT,
  CONTACT,
  NOBODY,
  TODAY,
} from './testing/samples';
import {
  undoClient,
  updateCall,
  updateClient,
  updatePayment,
} from './write-clients';
import { CLIENT_TAG } from './write-offers';

const TAG = '55555555-5555-4555-8555-555555555555';

let db: FakeLeadDb;
const member = (accountId = 'acc') => ({
  db: db as unknown as SupabaseClient,
  accountId,
  userId: 'user',
});
const client = () => db.tables.clients[0] as unknown as Client;
const refused = (key: string) => expect.objectContaining({ key });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(`${TODAY}T12:00:00.000Z`) });
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  Object.assign(db.tables.accounts[0], {
    default_currency: 'EUR',
    time_zone: 'Europe/Rome',
  });
  db.rawInsert('accounts', { id: 'other', default_currency: 'EUR' });
  db.rawInsert('clients', { ...aClient(), deal_id: 'deal' });
  return () => vi.useRealTimers();
});

describe('updateClient', () => {
  const update = (body: unknown) => updateClient(member(), CLIENT, body);

  it('notes down the accesses one at a time', async () => {
    await update({ access: 'Shopify', given_on: '2026-12-02' });
    await update({ access: 'Domain', given_on: TODAY });
    expect(client().accesses).toEqual({ Shopify: '2026-12-02', Domain: TODAY });
    await update({ access: 'Shopify', given_on: null });
    expect(client().accesses).toEqual({ Domain: TODAY });
    await expect(
      update({ access: 'The keys', given_on: TODAY })
    ).rejects.toEqual(refused('notFound'));
  });

  it('changes only what it is told', async () => {
    await update({ notes: ' Prefers mornings ', delay_days: 2 });
    await update({
      delivered_on: '2026-12-20',
      delivery_url: 'https://a.test',
    });
    await update({ launched_on: '2026-12-22', status: 'paused' });
    expect(client()).toMatchObject({
      notes: 'Prefers mornings',
      delay_days: 2,
      delivered_on: '2026-12-20',
      delivery_url: 'https://a.test/',
      launched_on: '2026-12-22',
      status: 'paused',
    });
    await update({ delivered_on: null, notes: '' });
    expect(client()).toMatchObject({ delivered_on: null, notes: null });
  });

  it.each([
    ['dayInFuture', { delivered_on: '2026-12-30' }],
    ['dayInFuture', { access: 'Domain', given_on: '2026-12-30' }],
    ['day', { launched_on: 'soon' }],
    ['delayDays', { delay_days: -1 }],
    ['deliveryLink', { delivery_url: 'shop.test' }],
    ['unknownStatus', { status: 'gone' }],
  ])('is refused with %s', async (key, body) => {
    await expect(update(body)).rejects.toEqual(refused(key));
    expect(client()).toMatchObject(aClient());
  });

  it('does not start again with whoever has withdrawn', async () => {
    const cancelled_at = `${TODAY}T10:00:00.000Z`;
    db.rawInsert('offers', { ...anOffer({ cancelled_at }) });
    client().status = 'cancelled';
    for (const status of ['active', 'paused']) {
      await expect(update({ status })).rejects.toEqual(
        refused('clientWithdrew')
      );
    }
    await update({ status: 'refunded' });
    expect(client().status).toBe('refunded');
  });

  it('sees only the clients of the account', async () => {
    for (const run of [
      updateClient(member('other'), CLIENT, { delay_days: 1 }),
      updateClient(member(), NOBODY, { delay_days: 1 }),
    ]) {
      await expect(run).rejects.toEqual(refused('notFound'));
    }
  });
});

describe('updateCall', () => {
  const update = (body: unknown, number = 1) =>
    updateCall(member(), CLIENT, number, body);
  const calls = () => db.tables.client_calls;

  it('keeps what was there, one row a call', async () => {
    await update({ starts_at: '2026-12-29T09:00:00.000Z' });
    await update({ notes: 'All clear' });
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({ status: 'open', closed_on: null });
    await update({ status: 'held' });
    expect(calls()[0]).toMatchObject({
      number: 1,
      status: 'held',
      closed_on: TODAY,
      starts_at: '2026-12-29T09:00:00.000Z',
      notes: 'All clear',
    });
    await update({ closed_on: '2026-12-27' });
    await update({ notes: 'All clear now' });
    expect(calls()[0]).toMatchObject({
      status: 'held',
      closed_on: '2026-12-27',
    });
    await update({ status: 'open' });
    expect(calls()[0]).toMatchObject({ closed_on: null });
  });

  it.each([
    ['notFound', 5, { status: 'held' }],
    ['unknownStatus', 1, { status: 'maybe' }],
    ['dayInFuture', 1, { status: 'held', closed_on: '2026-12-30' }],
    ['day', 1, { starts_at: 'at ten' }],
  ])('is refused with %s', async (key, number, body) => {
    await expect(update(body, number)).rejects.toEqual(refused(key));
    expect(calls()).toEqual([]);
  });
});

describe('updatePayment', () => {
  const update = (body: unknown, number = 2, accountId = 'acc') =>
    updatePayment(member(accountId), CLIENT, number, body);
  const payment = () => db.tables.client_payments[0];

  beforeEach(() => {
    db.rawInsert('client_payments', {
      client_id: CLIENT,
      account_id: 'acc',
      number: 2,
      due_on: '2026-12-20',
      paid_on: null,
    });
  });

  it('is paid, or due another day', async () => {
    await update({ due_on: '2027-01-10' });
    expect(payment()).toMatchObject({ due_on: '2027-01-10', paid_on: null });
    await update({ paid_on: TODAY });
    expect(payment()).toMatchObject({ due_on: '2027-01-10', paid_on: TODAY });
    await update({ paid_on: null });
    expect(payment().paid_on).toBeNull();
  });

  it('is refused when it makes no sense', async () => {
    await expect(update({ paid_on: '2026-12-30' })).rejects.toEqual(
      refused('dayInFuture')
    );
    await expect(update({ paid_on: TODAY }, 3)).rejects.toEqual(
      refused('notFound')
    );
    await expect(update({ paid_on: TODAY }, 2, 'other')).rejects.toEqual(
      refused('notFound')
    );
    expect(payment().paid_on).toBeNull();
  });
});

describe('undoClient', () => {
  beforeEach(() => {
    db.rawInsert('deals', { id: 'deal', status: 'won' });
    db.rawInsert('tags', { id: TAG, account_id: 'acc', name: CLIENT_TAG });
    db.rawInsert('contact_tags', { contact_id: CONTACT, tag_id: TAG });
    db.rawInsert('contacts', { id: CONTACT, account_id: 'acc' });
  });

  it('puts the deal back, and takes the tag away', async () => {
    await undoClient(member(), CLIENT);
    expect(db.tables.clients).toEqual([]);
    expect(db.tables.deals[0].status).toBe('open');
    expect(db.tables.contact_tags).toEqual([]);
  });

  it('leaves the deal lost when they had withdrawn from the contract', async () => {
    db.tables.deals[0].status = 'lost';
    await undoClient(member(), CLIENT);
    expect(db.tables.deals[0].status).toBe('lost');
  });

  it('leaves the tag to who is still a client for something else', async () => {
    db.rawInsert('clients', { ...aClient({ offer_id: 'another' }), id: 'b' });
    await undoClient(member(), CLIENT);
    expect(db.tables.clients).toHaveLength(1);
    expect(db.tables.contact_tags).toHaveLength(1);
  });

  it('is only for the clients of the account', async () => {
    await expect(undoClient(member('other'), CLIENT)).rejects.toEqual(
      refused('notFound')
    );
    expect(db.tables.clients).toHaveLength(1);
  });
});
