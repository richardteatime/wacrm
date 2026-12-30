import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import {
  declineOffer,
  findOffer,
  markViewed,
  signOffer,
  type SignatureRequest,
} from './offer-page';
import type { Offer } from './offers';
import { anOffer, aPackage, CONTACT, SETTINGS } from './testing/samples';

const NOW = new Date('2026-12-29T23:30:00.000Z');
const BUYER = {
  name: 'Marta Bianchi',
  tax_id: 'BNCMRT',
  address: '1 Low Street',
};

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;
const offer = () => db.tables.offers[0] as unknown as Offer;
const told = () => db.tables.notifications.map(({ type }) => type);
const change = (over: Partial<Offer>) => Object.assign(offer(), over);
const find = async (now = NOW) => (await findOffer(client(), 'the-link', now))!;

async function sign(over: Partial<SignatureRequest> = {}) {
  const found = await find();
  const request = {
    digest: found.view.digest,
    buyer: BUYER,
    accepts: true,
    approves: 'marta  BIANCHI',
    ip: '10.0.0.1',
    userAgent: 'A phone',
    ...over,
  };
  return signOffer(client(), found, request, NOW);
}
const refused = (key: string) => expect.objectContaining({ key });

beforeEach(() => {
  sendPushToUsers.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('profiles', {
    account_id: 'acc',
    user_id: 'owner',
    account_role: 'owner',
  });
  db.rawInsert('contacts', { id: CONTACT, account_id: 'acc', name: 'Marta' });
  db.rawInsert('sales_settings', { account_id: 'acc', ...SETTINGS });
  db.rawInsert('offers', {
    ...anOffer(),
    account: { name: 'The Shop', time_zone: 'Europe/Rome' },
    clients: [],
  });
});

describe('findOffer', () => {
  it('knows only the offers there are', async () => {
    await expect(findOffer(client(), 'another')).resolves.toBeNull();
  });

  it('shows the contract filled in, on the clock of the account', async () => {
    const { view } = await find();
    expect(view).toMatchObject({
      number: '2026-007',
      from: 'The Shop',
      status: 'sent',
      date: '2026-12-28',
      // Past midnight in Rome.
      today: '2026-12-30',
      signed: null,
      clauses: SETTINGS.clauses,
    });
    expect(view.contract).toContain('Seller: Seller Ltd');
    // The rest of what the seller has typed in stays with them.
    expect(view.seller).toEqual({
      name: 'Seller Ltd',
      tax_id: 'IT1',
      email: 'hello@seller.test',
      privacy_url: undefined,
    });
  });

  it('asks only for what the contract says of whoever buys', async () => {
    expect((await find()).view.asks).toEqual(['name', 'tax_id', 'address']);
    db.tables.sales_settings[0].contract = 'Nobody is named here.';
    expect((await find()).view.asks).toEqual(['name']);
  });

  it('says nothing else of them to whoever has the link', async () => {
    change({
      buyer: { ...BUYER, email: 'marta@example.test', phone: '+39 1' },
    });
    expect((await find()).view.buyer).toEqual({
      ...BUYER,
      email: '',
      phone: '',
    });
  });

  it('keeps to ourselves what we prepare for the calls', async () => {
    const [call] = aPackage().calls;
    const notes = { agenda: 'Sell them', homework: 'Ask', bring: 'Cards' };
    change({ package: aPackage({ calls: [{ ...call, ...notes }] }) });
    const { view, offer: kept } = await find();
    expect(view.package.calls).toEqual([call]);
    expect(kept.package.calls[0]).toMatchObject(notes);
  });

  it('is paid once there is a client', async () => {
    for (const clients of [[{ id: 'c' }], { id: 'c' }]) {
      Object.assign(offer(), { clients });
      expect((await find()).view.status).toBe('paid');
    }
  });
});

describe('opening it', () => {
  it('is told to the team, the first time', async () => {
    await markViewed(client(), await find());
    expect(offer().viewed_at).toEqual(expect.any(String));
    await markViewed(client(), await find());
    expect(told()).toEqual(['offer_viewed']);
    expect(db.tables.notifications[0]).toMatchObject({
      user_id: 'owner',
      contact_id: CONTACT,
      body: 'Marta · Shop',
    });
    expect(sendPushToUsers).toHaveBeenCalledTimes(1);
  });

  it('means that somebody has sent it, and the agent leaves the chat', async () => {
    db.rawInsert('conversations', { account_id: 'acc', contact_id: CONTACT });
    await markViewed(client(), await find());
    const [chat] = db.tables.conversations;
    expect(chat).not.toHaveProperty('ai_autoreply_disabled');
    change({ sent_at: null, viewed_at: null });
    await markViewed(client(), await find());
    expect(offer().sent_at).toBe(offer().viewed_at);
    expect(chat.ai_autoreply_disabled).toBe(true);
  });

  it('is no news once it is withdrawn', async () => {
    change({ withdrawn_at: '2026-12-29T09:00:00.000Z' });
    await markViewed(client(), await find());
    expect(offer().viewed_at).toBeNull();
    expect(told()).toEqual([]);
  });
});

describe('signing it', () => {
  it('keeps the text as it was signed, and its fingerprint', async () => {
    await sign();
    const { signature, signed_at, buyer } = offer();
    expect(signed_at).toBe(NOW.toISOString());
    expect(buyer).toMatchObject(BUYER);
    const { contract, hash } = signature!;
    expect(contract).toContain('Buyer: Marta Bianchi, BNCMRT, 1 Low Street');
    expect(contract).toContain('Signed on December 30, 2026 by Marta Bianchi');
    expect(contract).toContain('IP address: 10.0.0.1. Device: A phone.');
    expect(contract).toContain(
      `Second signature of Marta Bianchi, to approve one by one: ${SETTINGS.clauses}`
    );
    expect(hash).toBe(createHash('sha256').update(contract).digest('hex'));
    expect(told()).toEqual(['offer_signed']);

    // Whatever the settings say from then on.
    db.tables.sales_settings[0].contract = 'Another contract';
    expect((await find()).view).toMatchObject({
      status: 'signed',
      signed: {
        name: 'Marta Bianchi',
        day: '2026-12-30',
        contract,
        hash,
        payment_url: 'https://pay.test/seller',
      },
    });
  });

  it('leaves them two weeks to withdraw, and the copy says so', async () => {
    await sign();
    expect(offer().signature).toMatchObject({
      withdraw_until: '2027-01-13',
      contract: expect.stringContaining('can withdraw until January 13, 2027'),
    });
    const withdrawal = {
      until: '2027-01-13',
      statement: expect.stringMatching(
        /^I, Marta Bianchi, .* signed on December 30, 2026\.$/
      ),
    };
    expect((await find()).view.withdrawal).toEqual(withdrawal);
    // Whatever the settings say from then on, and also once it is paid.
    db.tables.sales_settings[0].withdrawal_days = 0;
    Object.assign(offer(), { clients: [{ id: 'c' }] });
    expect((await find()).view.withdrawal).toEqual(withdrawal);
  });

  it('leaves them the two weeks, even if we take the offer back', async () => {
    await sign();
    change({ withdrawn_at: '2026-12-30T09:00:00.000Z' });
    expect((await find()).view).toMatchObject({
      status: 'withdrawn',
      withdrawal: { until: '2027-01-13' },
    });
  });

  it('closes the other offers they have been sent', async () => {
    const sent = '2026-12-27T09:00:00.000Z';
    const other = (id: string, over: object) =>
      db.rawInsert('offers', {
        ...anOffer({ id, token: id, sent_at: sent }),
        clients: [],
        ...over,
      });
    other('sent', {});
    other('declined', { declined_at: sent });
    other('draft', { sent_at: null });
    other('signed', { signed_at: sent });
    other('paid', { clients: [{ id: 'c' }] });
    other('of-another', { contact_id: 'another' });
    await sign();
    const closed = db.tables.offers
      .filter(({ withdrawn_at }) => withdrawn_at)
      .map(({ id }) => id);
    expect(closed).toEqual(['sent', 'declined']);
  });

  it('leaves open what we have sent since they paid', async () => {
    Object.assign(offer(), { clients: [{ id: 'c' }] });
    db.rawInsert('offers', {
      ...anOffer({ id: 'b', token: 'b' }),
      clients: [],
    });
    await sign();
    expect(db.tables.offers[1].withdrawn_at).toBeNull();
  });

  it('is no longer for whoever had their money back', async () => {
    Object.assign(offer(), { clients: [{ id: 'c', status: 'refunded' }] });
    expect((await find()).view.status).toBe('withdrawn');
    await expect(sign()).rejects.toEqual(refused('offerClosed'));
    await expect(declineOffer(client(), await find())).rejects.toEqual(
      refused('offerClosed')
    );
    await markViewed(client(), await find());
    expect(offer()).toMatchObject({ signed_at: null, viewed_at: null });
    expect(told()).toEqual([]);
  });

  it('is for good where nobody may withdraw', async () => {
    db.tables.sales_settings[0].withdrawal_days = 0;
    await sign();
    const { withdraw_until, contract } = offer().signature!;
    expect(withdraw_until).toBeNull();
    expect(contract).not.toContain('withdraw');
    expect((await find()).view.withdrawal).toBeNull();
  });

  it('happens once', async () => {
    await sign();
    const first = offer().signature;
    await expect(sign()).rejects.toEqual(refused('alreadySigned'));
    expect(offer().signature).toBe(first);
  });

  it.each([
    ['mustAccept', { accepts: false }],
    // A tick is not a signature, nor is half a name.
    ['mustApprove', { approves: true }],
    ['mustApprove', { approves: 'Marta' }],
    ['buyerData', { buyer: { ...BUYER, tax_id: ' ' } }],
    ['offerChanged', { digest: 'what it said yesterday' }],
  ])('is refused with %s', async (key, over) => {
    await expect(sign(over)).rejects.toEqual(refused(key));
    expect(offer().signed_at).toBeNull();
    expect(told()).toEqual([]);
  });

  it('takes one signature when there is nothing to approve', async () => {
    db.tables.sales_settings[0].clauses = null;
    await sign({ approves: '' });
    expect(offer().signature?.contract).not.toContain('Second signature');
  });

  it('is only for the text they have read', async () => {
    const { digest } = (await find()).view;
    change({ price_cents: 350_000 });
    await expect(sign({ digest })).rejects.toEqual(refused('offerChanged'));
    const before = (await find()).view.digest;
    db.tables.sales_settings[0].withdrawal_days = 30;
    const after = (await find()).view.digest;
    expect(after).not.toBe(before);
    // What we have promised next to it counts as well.
    change({ message: 'With a free domain' });
    expect((await find()).view.digest).not.toBe(after);
    // Changed in the very moment they sign.
    const found = await find();
    change({ updated_at: '2026-12-29T23:29:59.000Z' });
    const request = { digest: found.view.digest, buyer: BUYER };
    await expect(
      signOffer(
        client(),
        found,
        {
          ...request,
          accepts: true,
          approves: BUYER.name,
          ip: '',
          userAgent: '',
        },
        NOW
      )
    ).rejects.toEqual(refused('offerChanged'));
    expect(offer().signed_at).toBeNull();
  });

  it('is too late once it is withdrawn', async () => {
    change({ withdrawn_at: '2026-12-29T09:00:00.000Z' });
    await expect(sign()).rejects.toEqual(refused('offerClosed'));
  });

  it.each([
    ['sent', {}],
    ['declined', { declined_at: '2026-12-28T12:00:00.000Z' }],
    ['a draft', { sent_at: null }],
  ])('is too late after the last day, once %s', async (_name, over) => {
    change({ valid_until: '2026-12-29', ...over });
    await expect(sign()).rejects.toMatchObject({
      key: 'offerOver',
      values: { day: 'December 29, 2026' },
      status: 409,
    });
    // Whoever has paid may sign whenever they like.
    Object.assign(offer(), { clients: [{ id: 'c' }] });
    await sign();
    expect(offer().signed_at).not.toBeNull();
  });

  it('waits until we have filled in our part of the contract', async () => {
    const [settings] = db.tables.sales_settings;
    settings.seller = { ...SETTINGS.seller, name: '' };
    await expect(sign()).rejects.toEqual(refused('offerIncomplete'));
    settings.contract = null;
    await expect(sign()).rejects.toEqual(refused('offerIncomplete'));
    settings.seller = SETTINGS.seller;
    await sign();
    expect(offer().signature?.contract).toContain('Seller Ltd, tax number IT1');
  });

  it('can follow a no, and a payment', async () => {
    change({ declined_at: '2026-12-29T09:00:00.000Z' });
    Object.assign(offer(), { clients: [{ id: 'c' }] });
    await sign();
    expect(offer()).toMatchObject({ declined_at: null });
    expect((await find()).view.status).toBe('paid');
  });

  it('leaves alone what the form does not ask for', async () => {
    const buyer = { ...anOffer().buyer, email: 'marta@example.test' };
    change({ buyer });
    await sign({ buyer: { ...BUYER, email: 'other@example.test' } });
    expect(offer().buyer.email).toBe('marta@example.test');
  });
});

it('says who it was once they are no longer among the contacts', async () => {
  change({ contact_id: null, buyer: { ...anOffer().buyer, name: 'Marta B.' } });
  await sign();
  expect(db.tables.notifications[0]).toMatchObject({
    type: 'offer_signed',
    contact_id: null,
    body: 'Marta B. · Shop',
  });
});

describe('saying no', () => {
  const decline = async () => declineOffer(client(), await find());

  it('is told to the team, once', async () => {
    await decline();
    await decline();
    expect((await find()).view.status).toBe('declined');
    expect(told()).toEqual(['offer_declined']);
  });

  it('is too late once it is signed or paid', async () => {
    Object.assign(offer(), { clients: [{ id: 'c' }] });
    await expect(decline()).rejects.toEqual(refused('offerClosed'));
    Object.assign(offer(), { clients: [] });
    await sign();
    await expect(decline()).rejects.toEqual(refused('offerClosed'));
    expect(offer().declined_at).toBeNull();
  });

  it('is of no use once it is withdrawn', async () => {
    change({ withdrawn_at: '2026-12-29T09:00:00.000Z' });
    await expect(decline()).rejects.toEqual(refused('offerClosed'));
    expect(told()).toEqual([]);
  });
});
