import type { CallRecord, Client } from '../clients';
import type { Offer } from '../offers';
import type { PackageContent, PlannedCall } from '../packages';
import { DEFAULT_SALES_SETTINGS, type SalesSettings } from '../settings';

// Test-only: a package with a bit of everything, and what is made of it.

export const TODAY = '2026-12-29';
export const CONTACT = '11111111-1111-4111-8111-111111111111';
export const PACKAGE = '22222222-2222-4222-8222-222222222222';
export const OFFER = '33333333-3333-4333-8333-333333333333';
export const CLIENT = '44444444-4444-4444-8444-444444444444';
/** What the address says when it is anybody else's. */
export const NOBODY = '99999999-9999-4999-8999-999999999999';

const call = (
  title: string,
  anchor: PlannedCall['anchor'],
  days: number
): PlannedCall => ({
  title,
  anchor,
  days,
  agenda: '',
  homework: '',
  bring: '',
});

/** Ten days to deliver, once they have given us two things. */
export function aPackage(over: Partial<PackageContent> = {}): PackageContent {
  return {
    name: 'Shop',
    audience: 'Whoever starts from nothing',
    duration: '10 days, then 90 by your side',
    includes: ['A shop, online', 'Four calls'],
    excludes: 'the ads',
    delivery: 'Shop online',
    delivery_days: 10,
    accesses: ['Shopify', 'Domain'],
    support_days: 90,
    calls: [
      call('Start', 'start', 2),
      call('Handover', 'delivery', 0),
      call('First numbers', 'delivery', 7),
      call('After the launch', 'launch', 14),
    ],
    ...over,
  };
}

export const SETTINGS: SalesSettings = {
  ...DEFAULT_SALES_SETTINGS,
  seller: {
    name: 'Seller Ltd',
    address: '1 High Street',
    tax_id: 'IT1',
    email: 'hello@seller.test',
  },
  vat_rate: 22,
  payment_url: 'https://pay.test/seller',
  contract: [
    '# Contract {{offer_number}} of {{offer_date}}',
    'Seller: {{seller_name}}, {{seller_contact}}',
    'Buyer: {{buyer_name}}, {{buyer_tax_id}}, {{buyer_address}}',
    '{{package_name}} | {{price}} | {{payment_terms}}',
    '{{package_sheet}}',
    'Signed on {{signature_date}} by {{signature}}',
  ].join('\n'),
  clauses: 'I approve clauses 3 and 7.',
};

/** Three thousand in two instalments, sent yesterday. */
export function anOffer(over: Partial<Offer> = {}): Offer {
  return {
    id: OFFER,
    account_id: 'acc',
    contact_id: CONTACT,
    number: '2026-007',
    token: 'the-link',
    package: aPackage(),
    currency: 'EUR',
    price_cents: 300_000,
    vat_rate: 22,
    installments: 2,
    message: null,
    payment_url: 'https://pay.test/seller',
    valid_until: '2027-01-04',
    buyer: { name: 'Marta', tax_id: '', address: '', email: '', phone: '' },
    sent_at: '2026-12-28T10:00:00.000Z',
    viewed_at: null,
    declined_at: null,
    withdrawn_at: null,
    signed_at: null,
    signature: null,
    cancelled_at: null,
    cancellation: null,
    receipt_sent_at: null,
    created_at: '2026-12-28T09:00:00.000Z',
    updated_at: '2026-12-28T09:00:00.000Z',
    ...over,
  };
}

/** They paid on the 1st of December, and that is all. */
export function aClient(over: Partial<Client> = {}): Client {
  return {
    id: CLIENT,
    account_id: 'acc',
    contact_id: CONTACT,
    offer_id: OFFER,
    name: 'Marta',
    package: aPackage(),
    started_on: '2026-12-01',
    accesses: {},
    delay_days: 0,
    delivered_on: null,
    delivery_url: null,
    launched_on: null,
    status: 'active',
    notes: null,
    alerts: [],
    created_at: '2026-12-01T09:00:00.000Z',
    ...over,
  };
}

/** A call that was held, on that day. */
export function held(number: number, closed_on: string): CallRecord {
  return { number, status: 'held', closed_on, starts_at: null, notes: null };
}
