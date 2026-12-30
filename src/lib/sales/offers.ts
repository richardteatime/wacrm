import { isOver, type ClientStatus } from './clients';
import { BUYER_FIELDS } from './contract';
import type { Day } from './days';
import { asFields, readText } from './input';
import type { PackageContent } from './packages';

/** Who buys, as the contract names them. */
export interface Buyer {
  name: string;
  tax_id: string;
  address: string;
  email: string;
  phone: string;
}
export type BuyerField = keyof Buyer;

export interface Signature {
  name: string;
  /** The text as it was signed, and its SHA-256. */
  contract: string;
  hash: string;
  ip: string;
  user_agent: string;
  /** The last day to withdraw from it, null when there is none. */
  withdraw_until: Day | null;
}

/** How the client withdrew from what they had signed. */
export interface Cancellation {
  /** What they told us, word for word. */
  statement: string;
  /** Where they want the receipt: an e-mail address or a phone number. */
  reply_to: string;
  ip: string;
  user_agent: string;
}

export interface Offer {
  id: string;
  account_id: string;
  contact_id: string | null;
  number: string;
  token: string;
  package: PackageContent;
  currency: string;
  /** Without VAT. */
  price_cents: number;
  vat_rate: number;
  installments: number;
  message: string | null;
  payment_url: string | null;
  /** The last day it can be signed. */
  valid_until: Day;
  buyer: Buyer;
  sent_at: string | null;
  viewed_at: string | null;
  declined_at: string | null;
  /** When we took it back. */
  withdrawn_at: string | null;
  signed_at: string | null;
  signature: Signature | null;
  /** When the client withdrew from the contract. */
  cancelled_at: string | null;
  cancellation: Cancellation | null;
  receipt_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export type OfferStatus =
  | 'draft'
  | 'sent'
  | 'viewed'
  | 'declined'
  | 'expired'
  | 'signed'
  | 'paid'
  | 'withdrawn'
  | 'cancelled';

type OfferDates = Pick<
  Offer,
  | 'valid_until'
  | 'sent_at'
  | 'viewed_at'
  | 'declined_at'
  | 'withdrawn_at'
  | 'signed_at'
  | 'cancelled_at'
>;

export function offerStatus(
  offer: OfferDates,
  today: Day,
  /** Whoever paid it. */
  client: { status: ClientStatus } | null = null
): OfferStatus {
  if (offer.cancelled_at) return 'cancelled';
  if (client) {
    // Once they have left, there is nothing more to sign.
    return offer.signed_at || !isOver(client.status) ? 'paid' : 'withdrawn';
  }
  if (offer.withdrawn_at) return 'withdrawn';
  if (offer.signed_at) return 'signed';
  if (!offer.sent_at && !offer.declined_at) return 'draft';
  // Whoever said no may think again, but not after the last day.
  if (offer.valid_until < today) return 'expired';
  if (offer.declined_at) return 'declined';
  return offer.viewed_at ? 'viewed' : 'sent';
}

const OPEN: readonly OfferStatus[] = ['draft', 'sent', 'viewed', 'declined'];

/** Whoever said no may think again; whoever has paid may still have to. */
export function canBeSigned(status: OfferStatus, isSigned: boolean): boolean {
  return !isSigned && (OPEN.includes(status) || status === 'paid');
}

export const BUYER_KEYS = BUYER_FIELDS.map(
  (field) => field.slice('buyer_'.length) as BuyerField
);

export function readBuyer(value: unknown): Buyer {
  const fields = asFields(value);
  return Object.fromEntries(
    // On one line: in the contract, a new one could pass for a heading.
    BUYER_KEYS.map((key) => [
      key,
      readText(fields[key], 300).replace(/\s+/g, ' '),
    ])
  ) as unknown as Buyer;
}

/** The same name typed again: accents, capitals and spaces are let go. */
export function isSameName(typed: unknown, name: string): boolean {
  const letters = (text: string) =>
    text
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .toLowerCase();
  const again = typeof typed === 'string' ? letters(typed) : '';
  return again !== '' && again === letters(name);
}

/** The path of the page where it is read and signed. */
export function offerPath(token: string): string {
  return `/offer/${token}`;
}
