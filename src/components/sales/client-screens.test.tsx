import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import messages from '@app-messages';
import type { Client } from '@/lib/sales/clients';
import { clientOverview } from '@/lib/sales/overview';
import { planPayments } from '@/lib/sales/payments';
import type { ClientRow } from '@/lib/sales/queries';
import { aClient, held, OFFER, TODAY } from '@/lib/sales/testing/samples';
import { ClientCalls } from './client-calls';
import { ClientDelivery } from './client-delivery';
import { ClientList } from './client-list';
import { ClientPayments } from './client-payments';
import { ClientSupport } from './client-support';
import type { ClientCard } from './client-view';

const ACCESSES = { Shopify: '2026-12-02', Domain: '2026-12-04' };

/** Two instalments: the first paid when they started. */
function row(over: Partial<ClientRow> = {}): ClientRow {
  const client = aClient(over as Partial<Client>);
  const [first, second] = planPayments(300_000, 2, client.started_on);
  return {
    ...client,
    contact: null,
    offer: {
      id: OFFER,
      number: '2026-007',
      token: 'the-link',
      currency: 'EUR',
      price_cents: 300_000,
      vat_rate: 22,
      installments: 2,
      signed_at: null,
      cancelled_at: null,
      cancellation: null,
      receipt_sent_at: null,
    },
    calls: [held(1, '2026-12-03')],
    payments: [
      { ...first, paid_on: first.due_on },
      { ...second, paid_on: null },
    ],
    bookings: [],
    ...over,
  };
}

const ACCOUNT = { currency: 'EUR', timeZone: 'Europe/Rome', today: TODAY };

const card = (client: ClientRow): ClientCard => ({
  client,
  overview: clientOverview(client, client.bookings, TODAY),
  account: ACCOUNT,
  isLocked: false,
  change: async () => true,
});

function show(node: ReactNode): { html: string; text: string } {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="Europe/Rome"
      now={new Date(`${TODAY}T12:00:00.000Z`)}
    >
      {node}
    </NextIntlClientProvider>
  );
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

describe('ClientList', () => {
  const list = (...clients: ClientRow[]) =>
    show(<ClientList clients={clients} account={ACCOUNT} />);

  it('says how it is going with each, in the order they need us', () => {
    const { html, text } = list(
      row({ id: 'b', name: 'Bruno', status: 'paused' }),
      row({ id: 'm', name: 'Marta', accesses: ACCESSES, delay_days: 30 }),
      row({ id: 'z', name: 'Zoe', accesses: ACCESSES })
    );
    const links = [...html.matchAll(/href="\/clients\/(\w)"/g)];
    expect(links.map(([, id]) => id)).toEqual(['z', 'm', 'b']);
    expect(text).toContain('15 days late It was due on Mon, Dec 14, 2026');
    expect(text).toContain('15 days left To deliver by Wed, Jan 13, 2027');
    expect(text).toContain('1 of 2 paid €1,830 · Thu, Dec 31, 2026');
  });

  it('says what the days are waiting for', () => {
    const { text } = list(row({ calls: [], accesses: ACCESSES }));
    expect(text).toContain('Days not started yet first call missing');
    expect(list(row()).text).toContain('Days not started yet 2 accesses');
  });

  it('says when a call is, or was, or had to be', () => {
    const on = (start: string) => list(row({ bookings: [start] })).text;
    expect(on('2026-12-30T09:00:00Z')).toContain('Wed, Dec 30, 10:00 AM');
    expect(on('2026-12-29T09:00:00Z')).toContain('how did it go?');
    const { text } = list(row({ delivered_on: '2026-12-20' }));
    expect(text).toContain('To book, it was for Sun, Dec 20, 2026');
  });

  it('says which instalment is late', () => {
    const { text } = list(row({ started_on: '2026-11-20' }));
    expect(text).toContain('€1,830 not paid It was due on Sun, Dec 20, 2026');
  });

  it('says what whoever withdrew has paid, and nothing else', () => {
    // Late on everything, had they not.
    const over = { started_on: '2026-11-20', accesses: ACCESSES };
    const cancelled = row({ ...over, status: 'cancelled' });
    expect(list(cancelled).text).toContain(
      'Days — Next call — Payments €1,830 paid'
    );
    cancelled.offer.cancelled_at = '2026-12-29T09:00:00.000Z';
    expect(list(cancelled).text).toContain('To refund by Tue, Jan 12, 2027');
    expect(list(row({ ...over, status: 'refunded' })).text).toContain(
      'Days — Next call — Payments —'
    );
  });

  it('shows where clients come from when there are none', () => {
    expect(list().html).toContain('href="/clients?tab=offers"');
  });
});

describe('the parts of a client', () => {
  it('lists what is missing before the days start', () => {
    const { text } = show(<ClientDelivery {...card(row({ calls: [] }))} />);
    expect(text).toContain('Still missing: Start Shopify Domain');
  });

  it('counts the days once they have', () => {
    const { text } = show(
      <ClientDelivery {...card(row({ accesses: ACCESSES, delay_days: 30 }))} />
    );
    expect(text).toContain('15 days left Counted from December 4, 2026.');
    expect(text).toContain('To deliver by January 13, 2027.');
  });

  it('says how it went once it is delivered', () => {
    const delivered = (delivered_on: string) =>
      show(
        <ClientDelivery {...card(row({ accesses: ACCESSES, delivered_on }))} />
      ).text;
    expect(delivered('2026-12-13')).toContain('In time');
    expect(delivered('2026-12-16')).toContain('2 days late');
  });

  it('opens the next call, and leaves the others closed', () => {
    const { html } = show(<ClientCalls {...card(row())} />);
    expect(html).toContain('1 of 4 held');
    const open = html.match(/aria-expanded="true"/g);
    expect(open).toHaveLength(1);
  });

  it('stop for whoever has withdrawn', () => {
    const over = { started_on: '2026-11-20', accesses: ACCESSES };
    const late = card(row(over));
    const out = card(row({ ...over, status: 'cancelled' }));
    const { payments, delivery } = messages.Sales.client;
    expect(show(<ClientPayments {...late} />).text).toContain(payments.late);
    expect(show(<ClientPayments {...out} />).text).not.toContain(payments.late);
    expect(show(<ClientDelivery {...late} />).text).toContain('days late');
    const { text } = show(<ClientDelivery {...out} />);
    expect(text).toContain(delivery.stopped);
    expect(text).not.toContain('late');
    expect(show(<ClientSupport {...late} />).text).toContain('90 days');
    expect(show(<ClientSupport {...out} />).html).toBe('');
    expect(show(<ClientCalls {...late} />).text).toContain('To book');
    const calls = show(<ClientCalls {...out} />);
    expect(calls.text).toContain('Held on Thu, Dec 3, 2026');
    expect(calls.text).not.toContain('To book');
    expect(calls.html).not.toContain('aria-expanded="true"');
  });

  it('takes back a payment, but not the one that made them a client', () => {
    const client = row();
    const undo = messages.Sales.client.payments.undo;
    const { html, text } = show(<ClientPayments {...card(client)} />);
    expect(text).toContain('€3,660 in total, VAT included');
    expect(html).not.toContain(undo);
    client.payments[1].paid_on = TODAY;
    expect(show(<ClientPayments {...card(client)} />).html).toContain(undo);
  });
});
