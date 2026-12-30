import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(),
}));

import {
  anOffer,
  aPackage,
  CLIENT,
  CONTACT,
  NOBODY,
  OFFER,
  PACKAGE,
  SETTINGS,
  TODAY,
} from './testing/samples';
import type { Offer } from './offers';
import {
  CLIENT_TAG,
  createOffer,
  deleteDraft,
  editOffer,
  markOfferSent,
  markReceiptSent,
  payOffer,
  withdrawOffer,
} from './write-offers';

const FORM = {
  contact_id: CONTACT,
  package_id: PACKAGE,
  price_cents: 280_000,
  installments: 2,
  valid_until: '2027-01-05',
  message: ' As agreed ',
  payment_url: '',
  buyer: { name: 'Marta' },
};
const AT = '2026-12-28T12:00:00.000Z';
const CANCELLED = { signed_at: AT, cancelled_at: AT };

let db: FakeLeadDb;
const member = (accountId = 'acc') => ({
  db: db as unknown as SupabaseClient,
  accountId,
  userId: 'user',
});
const offers = () => db.tables.offers as unknown as Offer[];
const add = (over: Partial<Offer> = {}) => {
  const row = { ...anOffer(over) };
  db.rawInsert('offers', row);
  return row.id;
};
const buy = (offer_id = OFFER) => db.rawInsert('clients', { offer_id });
const refused = (key: string) => expect.objectContaining({ key });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(`${TODAY}T12:00:00.000Z`) });
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  Object.assign(db.tables.accounts[0], {
    default_currency: 'EUR',
    time_zone: 'Europe/Rome',
  });
  db.rawInsert('contacts', { id: CONTACT, account_id: 'acc', name: 'Marta' });
  db.rawInsert('conversations', { account_id: 'acc', contact_id: CONTACT });
  db.rawInsert('packages', {
    id: PACKAGE,
    account_id: 'acc',
    content: aPackage(),
  });
  db.rawInsert('sales_settings', { account_id: 'acc', ...SETTINGS });
  return () => vi.useRealTimers();
});

describe('createOffer', () => {
  it('keeps a copy of the package, and the terms of the day', async () => {
    const { id } = await createOffer(member(), FORM);
    expect(offers()[0]).toMatchObject({
      id,
      account_id: 'acc',
      created_by: 'user',
      number: '2026-001',
      package: aPackage(),
      currency: 'EUR',
      vat_rate: 22,
      price_cents: 280_000,
      message: 'As agreed',
      payment_url: null,
      buyer: { name: 'Marta', tax_id: '' },
    });
    // 192 random bits.
    expect(offers()[0].token).toMatch(/^[\w-]{32}$/);
  });

  it('numbers them within the year', async () => {
    add({ id: 'a', number: '2025-040' });
    add({ id: 'b', number: '2026-009' });
    add({ id: 'c', number: '2026-1200' });
    await createOffer(member(), FORM);
    expect(offers().at(-1)?.number).toBe('2026-1201');
    vi.setSystemTime('2027-01-01T09:00:00.000Z');
    await createOffer(member(), FORM);
    expect(offers().at(-1)?.number).toBe('2027-001');
  });

  it('takes the next number when a colleague is faster', async () => {
    db.beforeInsert = () => {
      db.beforeInsert = null;
      add({ number: '2026-001' });
    };
    await createOffer(member(), FORM);
    expect(offers().map(({ number }) => number)).toEqual([
      '2026-001',
      '2026-002',
    ]);
  });

  it.each([
    ['notFound', { contact_id: NOBODY }],
    ['notFound', { contact_id: 'x' }],
    ['notFound', { package_id: NOBODY }],
    ['validUntil', { valid_until: '2026-12-28' }],
    ['price', { price_cents: -1 }],
    ['installments', { installments: 13 }],
    ['paymentLink', { payment_url: 'pay' }],
  ])('is refused with %s', async (key, over) => {
    await expect(createOffer(member(), { ...FORM, ...over })).rejects.toEqual(
      refused(key)
    );
    expect(offers()).toEqual([]);
  });

  it('sees nothing of another account', async () => {
    db.rawInsert('accounts', { id: 'other', default_currency: 'EUR' });
    await expect(createOffer(member('other'), FORM)).rejects.toEqual(
      refused('notFound')
    );
  });
});

describe('editOffer', () => {
  it('changes it, and opens it again', async () => {
    add({ declined_at: AT, valid_until: '2026-12-28' });
    await editOffer(member(), OFFER, { ...FORM, package_id: undefined });
    expect(offers()[0]).toMatchObject({
      price_cents: 280_000,
      valid_until: '2027-01-05',
      declined_at: null,
      token: 'the-link',
      sent_at: anOffer().sent_at,
    });
    // What the signature is checked against.
    expect(offers()[0].updated_at).not.toBe(anOffer().updated_at);
  });

  it('takes another package only when asked to', async () => {
    add();
    db.tables.packages[0].content = aPackage({ name: 'Shop, 2027' });
    await editOffer(member(), OFFER, { ...FORM, package_id: undefined });
    expect(offers()[0].package.name).toBe('Shop');
    await editOffer(member(), OFFER, FORM);
    expect(offers()[0].package.name).toBe('Shop, 2027');
  });

  it.each([
    ['alreadySigned', { signed_at: AT }],
    ['offerClosed', { withdrawn_at: AT }],
  ])('is refused with %s', async (key, over) => {
    add(over);
    await expect(editOffer(member(), OFFER, FORM)).rejects.toEqual(
      refused(key)
    );
    expect(offers()[0].price_cents).toBe(300_000);
  });

  it('leaves what is paid, and what is of others', async () => {
    add();
    await expect(editOffer(member('other'), OFFER, FORM)).rejects.toEqual(
      refused('notFound')
    );
    buy();
    await expect(editOffer(member(), OFFER, FORM)).rejects.toEqual(
      refused('alreadyPaid')
    );
  });
});

describe('markOfferSent', () => {
  it('remembers the first time, and takes the agent out of the chat', async () => {
    add({ sent_at: null });
    await markOfferSent(member(), OFFER);
    const { sent_at } = offers()[0];
    expect(sent_at).toEqual(expect.any(String));
    expect(db.tables.conversations[0].ai_autoreply_disabled).toBe(true);
    vi.setSystemTime(`${TODAY}T13:00:00.000Z`);
    await markOfferSent(member(), OFFER);
    expect(offers()[0].sent_at).toBe(sent_at);
  });

  it('waits until the contract is complete', async () => {
    add({ sent_at: null });
    const settings = db.tables.sales_settings[0];
    settings.contract = `${SETTINGS.contract}\n{{court}}, {{place}}`;
    await expect(markOfferSent(member(), OFFER)).rejects.toMatchObject({
      key: 'contractIncomplete',
      values: { fields: 'competent court and place of signing' },
    });
    expect(offers()[0].sent_at).toBeNull();
    expect(db.tables.conversations[0]).not.toHaveProperty(
      'ai_autoreply_disabled'
    );
  });

  it('says who sells, even without a contract', async () => {
    add({ sent_at: null });
    const [settings] = db.tables.sales_settings;
    settings.contract = null;
    settings.seller = {};
    await expect(markOfferSent(member(), OFFER)).rejects.toMatchObject({
      key: 'contractIncomplete',
    });
    settings.seller = { name: 'Seller Ltd', tax_id: 'IT1' };
    await markOfferSent(member(), OFFER);
    expect(offers()[0].sent_at).toEqual(expect.any(String));
  });

  it.each([
    ['offerClosed', { withdrawn_at: AT }],
    ['offerExpired', { valid_until: '2026-12-28' }],
  ])('is refused with %s', async (key, over) => {
    add({ sent_at: null, ...over });
    await expect(markOfferSent(member(), OFFER)).rejects.toEqual(refused(key));
  });
});

describe('taking an offer back', () => {
  it('closes the link, also of one that is signed', async () => {
    add({ signed_at: AT });
    await withdrawOffer(member(), OFFER, { signed: true });
    const { withdrawn_at } = offers()[0];
    expect(withdrawn_at).toEqual(expect.any(String));
    vi.setSystemTime(`${TODAY}T13:00:00.000Z`);
    await withdrawOffer(member(), OFFER, { signed: true });
    expect(offers()[0].withdrawn_at).toBe(withdrawn_at);
  });

  it('stops when it has been signed in the meantime', async () => {
    add({ signed_at: AT });
    await expect(
      withdrawOffer(member(), OFFER, { signed: false })
    ).rejects.toEqual(refused('alreadySigned'));
    expect(offers()[0].withdrawn_at).toBeNull();
    offers()[0].signed_at = null;
    await withdrawOffer(member(), OFFER, { signed: false });
    expect(offers()[0].withdrawn_at).toEqual(expect.any(String));
  });

  it('comes too late once it is paid', async () => {
    add();
    buy();
    await expect(withdrawOffer(member(), OFFER, {})).rejects.toEqual(
      refused('alreadyPaid')
    );
  });

  it('leaves alone what the client has withdrawn from', async () => {
    add(CANCELLED);
    await expect(
      withdrawOffer(member(), OFFER, { signed: true })
    ).rejects.toEqual(refused('offerClosed'));
    expect(offers()[0].withdrawn_at).toBeNull();
  });

  it('deletes only what nobody has seen', async () => {
    add();
    await expect(deleteDraft(member(), OFFER)).rejects.toEqual(
      refused('notDraft')
    );
    offers()[0].sent_at = null;
    await expect(deleteDraft(member('other'), OFFER)).rejects.toEqual(
      refused('notFound')
    );
    await deleteDraft(member(), OFFER);
    expect(offers()).toEqual([]);
  });
});

describe('markReceiptSent', () => {
  it('remembers when, once', async () => {
    add(CANCELLED);
    await markReceiptSent(member(), OFFER);
    const { receipt_sent_at } = offers()[0];
    expect(receipt_sent_at).toEqual(expect.any(String));
    vi.setSystemTime(`${TODAY}T13:00:00.000Z`);
    await markReceiptSent(member(), OFFER);
    expect(offers()[0].receipt_sent_at).toBe(receipt_sent_at);
  });

  it('is for whoever withdrew, from one of ours', async () => {
    add({ signed_at: AT });
    await expect(markReceiptSent(member(), OFFER)).rejects.toEqual(
      refused('offerClosed')
    );
    await expect(markReceiptSent(member('other'), OFFER)).rejects.toEqual(
      refused('notFound')
    );
  });
});

describe('payOffer', () => {
  const start = vi.fn();
  beforeEach(() => {
    start.mockReset().mockReturnValue(CLIENT);
    db.functions.start_client = start;
  });

  it('makes a client of them, with the first instalment paid', async () => {
    add({ signed_at: AT });
    await expect(
      payOffer(member(), OFFER, { paid_on: '2026-12-27' })
    ).resolves.toEqual({ client_id: CLIENT });
    expect(start).toHaveBeenCalledWith({
      p_account_id: 'acc',
      p_offer_id: OFFER,
      p_started_on: '2026-12-27',
      p_payments: [
        {
          number: 1,
          amount_cents: 150_000,
          due_on: '2026-12-27',
          paid_on: '2026-12-27',
        },
        {
          number: 2,
          amount_cents: 150_000,
          due_on: '2027-01-26',
          paid_on: null,
        },
      ],
      p_updated_at: anOffer().updated_at,
    });
    expect(db.tables.tags.map(({ name }) => name)).toEqual([CLIENT_TAG]);
    expect(db.tables.contact_tags).toHaveLength(1);
    expect(db.tables.conversations[0].ai_autoreply_disabled).toBe(true);
  });

  it('is today when nobody says, and never tomorrow', async () => {
    add();
    await payOffer(member(), OFFER, null);
    expect(start.mock.lastCall?.[0]).toMatchObject({ p_started_on: TODAY });
    await expect(
      payOffer(member(), OFFER, { paid_on: '2026-12-30' })
    ).rejects.toEqual(refused('dayInFuture'));
  });

  it.each([
    ['whoever has withdrawn', CANCELLED],
    ['an offer we took back', { withdrawn_at: AT }],
  ])('makes no client of %s', async (_name, over) => {
    add(over);
    await expect(payOffer(member(), OFFER, {})).rejects.toEqual(
      refused('offerClosed')
    );
    expect(start).not.toHaveBeenCalled();
  });

  it('has another look when the offer has just changed', async () => {
    add();
    start.mockReturnValue(null);
    await expect(payOffer(member(), OFFER, {})).rejects.toEqual(
      refused('changedMeanwhile')
    );
    expect(db.tables.contact_tags).toEqual([]);
  });

  it('is for the amount on the screen', async () => {
    add();
    const { updated_at } = anOffer();
    await expect(
      payOffer(member(), OFFER, { updated_at: '2026-12-01T00:00:00.000Z' })
    ).rejects.toEqual(refused('changedMeanwhile'));
    expect(start).not.toHaveBeenCalled();
    await payOffer(member(), OFFER, { updated_at });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('closes the other offers, unless they had already chosen', async () => {
    const other = (id: string) => add({ id, token: id, number: id });
    const isOpen = (id: string) =>
      db.tables.offers.find((one) => one.id === id)?.withdrawn_at === null;
    add();
    other('at-once');
    await payOffer(member(), OFFER, {});
    expect(isOpen('at-once')).toBe(false);
    other('since');
    db.rawInsert('clients', { id: CLIENT, offer_id: OFFER, account_id: 'acc' });
    await payOffer(member(), OFFER, {});
    expect(isOpen('since')).toBe(true);
  });

  it('works for a contact who is no longer there', async () => {
    add({ contact_id: null });
    await payOffer(member(), OFFER, {});
    expect(db.tables.contact_tags).toEqual([]);
  });
});
