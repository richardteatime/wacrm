import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '@app-messages';
import type { ContactSales, OfferRow } from '@/lib/sales/queries';
import { anOffer, CLIENT, TODAY } from '@/lib/sales/testing/samples';
import type { Contact } from '@/types';

const canSend = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-can', () => ({ useCan: canSend }));

import { OfferCard } from './offer-card';

const AT = '2026-12-28T12:00:00.000Z';
const CANCELLED = { signed_at: AT, cancelled_at: AT };
const { actions, receiptDue } = messages.Sales.offers;

/** What the card says, and its buttons with the first one last pressed. */
function card(over: Partial<OfferRow>, today = TODAY) {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <OfferCard
        offer={{ ...anOffer(), contact: null, client: null, ...over }}
        contact={{} as Contact}
        sales={{ account: { today, timeZone: 'Europe/Rome' } } as ContactSales}
        onChange={async () => {}}
      />
    </NextIntlClientProvider>
  );
  const buttons = [...html.matchAll(/<button.*?<\/button>/g)].map(([one]) =>
    one.replace(/<[^>]+>/g, '')
  );
  return { text: html.replace(/<[^>]+>/g, ''), buttons };
}

beforeEach(() => {
  canSend.mockReturnValue(true);
  vi.stubGlobal('window', { location: { origin: 'https://crm.test' } });
});
afterEach(() => vi.unstubAllGlobals());

it('no longer asks whoever has left to sign it', () => {
  const paid = (status: 'active' | 'refunded') =>
    card({ sent_at: AT, client: { id: CLIENT, status } });
  const { story } = messages.Sales.offers;
  expect(paid('active').text).toContain(story.paidUnsigned);
  expect(paid('refunded').text).toContain(story.over);
  expect(paid('refunded').buttons).not.toContain(actions.copy);
});

describe('an offer the client has withdrawn from', () => {
  it('asks for the receipt until they have it', () => {
    const due = card(CANCELLED);
    expect(due.text).toContain('On December 28, 2026 the client withdrew');
    expect(due.text).toContain(receiptDue);
    expect(due.buttons).toContain(actions.receipt);

    const sent = card({ ...CANCELLED, receipt_sent_at: AT });
    expect(sent.text).not.toContain(receiptDue);
    expect(sent.buttons).not.toContain(actions.receipt);
    expect(sent.buttons).toContain(actions.open);
  });

  it('is only to be looked at by whoever cannot send', () => {
    canSend.mockReturnValue(false);
    expect(card(CANCELLED).buttons).toEqual([actions.open]);
  });

  it('says by when to refund them, as long as there is a reason to', () => {
    const refund = 'refund them by January 11, 2027';
    const client = (status: 'active' | 'cancelled' | 'refunded') =>
      card({ ...CANCELLED, client: { id: CLIENT, status } }, '2027-02-01').text;
    expect(client('cancelled')).toContain(refund);
    expect(client('refunded')).not.toContain('refund');
    // They bought as a business: the contract goes on.
    expect(client('active')).not.toContain('refund');
    // Paid with the link, they may not be a client here yet.
    expect(card(CANCELLED).text).toContain(refund);
    expect(card(CANCELLED, '2027-01-12').text).not.toContain('refund');
  });
});
