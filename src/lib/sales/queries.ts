import type { SupabaseClient } from '@supabase/supabase-js';
import { loadSalesAccount, type SalesAccount } from './account';
import type { CallRecord, Client, ClientStatus } from './clients';
import type { Offer } from './offers';
import type { Package } from './packages';
import type { ClientPayment } from './payments';
import { loadSalesSettings, type SalesSettings } from './settings';

// What the screens read, straight from the browser: people see the rows of
// their own account, and change them through the API.

interface Person {
  id: string;
  name: string | null;
  phone: string | null;
}

/** An offer in a list. The text that was signed is on its page. */
export type OfferRow = Omit<
  Offer,
  'account_id' | 'signature' | 'updated_at'
> & {
  contact: Person | null;
  /** Once it is paid. */
  client: { id: string; status: ClientStatus } | null;
};

const OFFER_COLUMNS =
  'id, contact_id, number, token, package, currency, price_cents, ' +
  'vat_rate, installments, message, payment_url, valid_until, buyer, ' +
  'sent_at, viewed_at, declined_at, withdrawn_at, signed_at, cancelled_at, ' +
  'cancellation, receipt_sent_at, created_at, ' +
  'contact:contacts(id, name, phone), client:clients(id, status)';

/** Enough to scroll through; the others are with their contact. */
const LIST_LENGTH = 200;

/** The offers of a contact, or the latest of all. The newest comes first. */
export async function loadOffers(
  db: SupabaseClient,
  contactId?: string
): Promise<OfferRow[]> {
  const offers = db.from('offers').select(OFFER_COLUMNS);
  const { data, error } = await (
    contactId ? offers.eq('contact_id', contactId) : offers
  )
    .order('created_at', { ascending: false })
    .limit(LIST_LENGTH);
  if (error) throw error;
  return (data as unknown as OfferRow[]).map((offer) => ({
    ...offer,
    vat_rate: Number(offer.vat_rate),
  }));
}

export async function loadPackages(db: SupabaseClient): Promise<Package[]> {
  const { data, error } = await db
    .from('packages')
    .select('id, content, price_cents, is_active, position')
    .order('position');
  if (error) throw error;
  return data as Package[];
}

/** What there is to say, and to choose from, about offers for a contact. */
export interface ContactSales {
  offers: OfferRow[];
  /** Those for sale. */
  packages: Package[];
  settings: SalesSettings;
  account: SalesAccount;
  /** When the contact last wrote to us. */
  lastInboundAt: string | null;
}

export async function loadContactSales(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<ContactSales> {
  const [offers, packages, settings, account, chat] = await Promise.all([
    loadOffers(db, contactId),
    loadPackages(db),
    loadSalesSettings(db, accountId),
    loadSalesAccount(db, accountId),
    db
      .from('conversations')
      .select('last_inbound_at')
      .eq('contact_id', contactId)
      .maybeSingle(),
  ]);
  if (chat.error) throw chat.error;
  return {
    offers,
    packages: packages.filter((pack) => pack.is_active),
    settings,
    account,
    lastInboundAt: chat.data?.last_inbound_at ?? null,
  };
}

export interface ClientRow extends Client {
  contact: (Person & { chat_id: string | null }) | null;
  offer: Pick<
    Offer,
    | 'id'
    | 'number'
    | 'token'
    | 'currency'
    | 'price_cents'
    | 'vat_rate'
    | 'installments'
    | 'signed_at'
    | 'cancelled_at'
    | 'cancellation'
    | 'receipt_sent_at'
  >;
  calls: CallRecord[];
  payments: ClientPayment[];
  /** When the calls are that they have booked since they are a client. */
  bookings: string[];
}

const CLIENT_COLUMNS =
  '*, offer:offers(id, number, token, currency, price_cents, vat_rate, ' +
  'installments, signed_at, cancelled_at, cancellation, receipt_sent_at), ' +
  'contact:contacts(id, name, phone, conversations(id), ' +
  'appointments(starts_at, status)), ' +
  'calls:client_calls(number, starts_at, status, closed_on, notes), ' +
  'payments:client_payments(number, amount_cents, due_on, paid_on)';

type LoadedClient = Omit<ClientRow, 'bookings' | 'contact'> & {
  contact:
    | (Person & {
        conversations: { id: string }[];
        appointments: { starts_at: string; status: string }[];
      })
    | null;
};

function toClientRow({ contact, ...client }: LoadedClient): ClientRow {
  const { appointments = [], conversations = [], ...person } = contact ?? {};
  // The call they bought in was before.
  const since = Date.parse(client.created_at);
  return {
    ...client,
    offer: { ...client.offer, vat_rate: Number(client.offer.vat_rate) },
    payments: client.payments.sort((a, b) => a.number - b.number),
    contact: contact && {
      ...(person as Person),
      chat_id: conversations[0]?.id ?? null,
    },
    bookings: appointments
      .filter(({ status }) => status === 'booked')
      .map(({ starts_at }) => starts_at)
      .filter((start) => Date.parse(start) >= since),
  };
}

export async function loadClients(db: SupabaseClient): Promise<ClientRow[]> {
  const { data, error } = await db
    .from('clients')
    .select(CLIENT_COLUMNS)
    .order('started_on', { ascending: false });
  if (error) throw error;
  return (data as unknown as LoadedClient[]).map(toClientRow);
}

/** Null when there is no such client. */
export async function loadClient(
  db: SupabaseClient,
  id: string
): Promise<ClientRow | null> {
  const { data, error } = await db
    .from('clients')
    .select(CLIENT_COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data && toClientRow(data as unknown as LoadedClient);
}
