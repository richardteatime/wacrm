import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '@app-messages';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

vi.mock('@/lib/push/send', () => ({ sendPushToUsers: vi.fn() }));

import { findOffer } from '@/lib/sales/offer-page';
import type { Offer } from '@/lib/sales/offers';
import { anOffer, SETTINGS } from '@/lib/sales/testing/samples';
import { OfferPage } from './offer-page';

const copy = messages.Offer;
const AT = '2026-12-28T20:15:00.000Z';
const SIGNED: Partial<Offer> = {
  signed_at: AT,
  signature: {
    name: 'Marta Bianchi',
    contract: '# What was signed',
    hash: 'f1n6e2',
    ip: '',
    user_agent: '',
  },
};
let db: FakeLeadDb;

/** What the client sees, as text and as markup. */
async function page(
  over: Partial<Offer> = {},
  { isPaid = false, isPreview = false } = {}
) {
  db.tables.offers = [];
  db.rawInsert('offers', {
    ...anOffer(over),
    account: { name: 'The Shop', time_zone: 'Europe/Rome' },
    clients: isPaid ? [{ id: 'c' }] : [],
  });
  const found = await findOffer(
    db as unknown as SupabaseClient,
    'the-link',
    new Date('2026-12-29T12:00:00.000Z')
  );
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <OfferPage token="the-link" initial={found!.view} isPreview={isPreview} />
    </NextIntlClientProvider>
  );
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('sales_settings', { account_id: 'acc', ...SETTINGS });
});

describe('an offer to decide on', () => {
  it('says what it costs, VAT included, and when to pay', async () => {
    const { text } = await page();
    expect(text).toContain('Shop €3,000 VAT 22% €660 Total €3,660');
    expect(text).toContain('First, on signing €1,830');
    expect(text).toContain('Number 2, after 30 days €1,830');
    expect(text).toContain('Valid until January 4, 2027');
  });

  it('says what they get, and what it takes', async () => {
    const { text } = await page();
    expect(text).toContain('A shop, online');
    expect(text).toContain('Not included: the ads');
    expect(text).toContain('10 days Shop online');
    // The first one is counted apart.
    expect(text).toContain('3 calls');
    expect(text).toContain('Shopify Domain');
  });

  it('shows the contract with a line where they still have to write', async () => {
    const { text } = await page();
    expect(text).toMatch(/Buyer: Marta, _+, _+/);
    expect(text).not.toContain('{{');
  });

  it('asks for what is missing, a tick, and the name once more', async () => {
    const { html } = await page();
    const fields = [...html.matchAll(/<input[^>]* name="(\w+)"/g)];
    expect(fields.map(([, name]) => name)).toEqual([
      'name',
      'tax_id',
      'address',
      'approves',
    ]);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).toContain(copy.approve);
    expect(html).toContain(copy.decline);
    db.tables.sales_settings[0].clauses = null;
    expect((await page()).html).not.toContain(copy.approve);
  });

  it('says next to the button what they buy, and that it is to be paid', async () => {
    const { text, html } = await page();
    expect(text).toContain(
      'Shop: €3,660 in all Paid in 2 instalments · 10 days, then 90 by your side'
    );
    expect(html).toContain(copy.submitToPay);
    const free = await page({ price_cents: 0 });
    expect(free.html).toContain(copy.submit);
    expect(free.html).not.toContain(copy.submitToPay);
  });

  it('cannot be signed by one of us', async () => {
    const { html } = await page({}, { isPreview: true });
    expect(html).toContain(copy.preview);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
  });
});

describe('an offer that is over', () => {
  it('is theirs to keep once it is signed, with what to pay', async () => {
    const { html, text } = await page(SIGNED);
    expect(text).toContain('Signed by Marta Bianchi on December 28, 2026');
    expect(html).toContain('href="https://pay.test/seller"');
    expect(text).toContain('Pay €1,830');
    expect(text).toContain('What was signed');
    expect(text).toContain('f1n6e2');
    expect(html).not.toContain('<form');
  });

  it('asks for no more money once it is paid', async () => {
    const { html, text } = await page(SIGNED, { isPaid: true });
    expect(text).toContain(copy.paidText);
    expect(html).not.toContain('pay.test');
  });

  it('can still be signed by whoever has paid first', async () => {
    const { html, text } = await page({}, { isPaid: true });
    expect(text).toContain(copy.paidUnsigned);
    expect(html).toContain(copy.submitToPay);
    expect(html).not.toContain(copy.decline);
  });

  it('says who sends the payment details when there is no link', async () => {
    const { text } = await page({ ...SIGNED, payment_url: null });
    expect(text).toContain(copy.paymentByUs);
  });

  it('has expired, or was declined', async () => {
    const expired = await page({ valid_until: '2026-12-28' });
    expect(expired.text).toContain('This offer expired on December 28, 2026');
    expect(expired.html).not.toContain('<form');
    const declined = await page({ declined_at: AT });
    expect(declined.text).toContain(copy.declinedTitle);
    // They may think again.
    expect(declined.html).toContain(copy.submitToPay);
  });

  it('says nothing more of itself once it is withdrawn', async () => {
    const { text } = await page({ withdrawn_at: AT });
    expect(text).toContain(copy.withdrawnText);
    expect(text).not.toContain('€');
    // Unless they had signed it: that is their copy.
    const signed = await page({ ...SIGNED, withdrawn_at: AT });
    expect(signed.text).toContain(copy.withdrawnSigned);
    expect(signed.text).toContain('What was signed');
  });
});
