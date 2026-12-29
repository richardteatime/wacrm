import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { zonedDayKey } from '@/lib/ai/usage-days';
import { getT } from '@/lib/i18n/translate';
import { alertAboutContact } from '@/lib/notifications/contact-alert';
import { usableTimeZone } from '@/lib/whatsapp/sending-rules';
import { fillContract, usesField, withBlanks } from './contract';
import { longDay, longMoment, type Day } from './days';
import { InputError } from './input';
import { offerContract } from './offer-text';
import {
  BUYER_KEYS,
  canBeSigned,
  isSameName,
  offerStatus,
  readBuyer,
  type Buyer,
  type BuyerField,
  type Offer,
  type OfferStatus,
  type Signature,
} from './offers';
import { loadSalesSettings, type Seller } from './settings';
import { lastWithdrawalDay, withdrawalStatement } from './withdrawal';

// The page an offer is read and signed on. Whoever has the link is let in,
// so it runs with the service role and only ever touches that one offer.

/** What the page shows. */
export interface OfferView {
  number: string;
  /** Who sends it. */
  from: string;
  seller: Pick<Seller, 'name' | 'tax_id' | 'email' | 'privacy_url'>;
  status: OfferStatus;
  date: Day;
  today: Day;
  valid_until: Day;
  package: Offer['package'];
  price_cents: number;
  vat_rate: number;
  currency: string;
  installments: number;
  message: string | null;
  /** To read before signing, with the placeholders for whoever signs. */
  contract: string;
  clauses: string | null;
  /** What to ask for: the name, and what else the contract says of them. */
  asks: BuyerField[];
  /** What we already know of that. The rest is empty: links get around. */
  buyer: Buyer;
  /** Sent back with the signature: what is signed is what was read. */
  digest: string;
  /** For how many days a private person may withdraw once they have signed. */
  withdrawal_days: number;
  signed: {
    name: string;
    day: Day;
    contract: string;
    hash: string;
    payment_url: string | null;
  } | null;
  /** As long as they may withdraw: the last day, and what they would say. */
  withdrawal: { until: Day; statement: string } | null;
  /** They have: what they said and when, and where the receipt goes. */
  cancelled: { statement: string; at: string; reply_to: string } | null;
}

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

export interface FoundOffer {
  offer: Offer;
  /** Once it is paid. */
  client: { id: string; name: string } | null;
  view: OfferView;
  timeZone: string;
}

/** Null when there is no such offer. */
export async function findOffer(
  db: SupabaseClient,
  token: string,
  now: Date = new Date()
): Promise<FoundOffer | null> {
  const { data, error } = await db
    .from('offers')
    .select('*, account:accounts(name, time_zone), clients(id, name)')
    .eq('token', token)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const { account, clients, ...row } = data;
  const client = onlyOne<FoundOffer['client']>(clients);
  const offer: Offer = { ...row, vat_rate: Number(row.vat_rate) };
  const settings = await loadSalesSettings(db, offer.account_id);
  const timeZone = usableTimeZone(account?.time_zone);
  const today = zonedDayKey(now, timeZone);
  const date = zonedDayKey(offer.created_at, timeZone);
  const contract = offerContract(offer, settings, date);
  const asks = BUYER_KEYS.filter(
    (key) => key === 'name' || usesField(contract, `buyer_${key}`)
  );
  const { price_cents, vat_rate, currency, installments } = offer;
  const { signature, cancelled_at, cancellation } = offer;
  const { name, tax_id, email, privacy_url } = settings.seller;
  const status = offerStatus(offer, today, client !== null);
  const isInForce = status === 'signed' || status === 'paid';
  const signedOn = signature && zonedDayKey(offer.signed_at!, timeZone);

  return {
    offer,
    client,
    timeZone,
    view: {
      number: offer.number,
      from: account?.name ?? '',
      seller: { name, tax_id, email, privacy_url },
      status,
      date,
      today,
      valid_until: offer.valid_until,
      package: offer.package,
      price_cents,
      vat_rate,
      currency,
      installments,
      message: offer.message,
      contract,
      clauses: settings.clauses,
      buyer: { ...readBuyer(null), ...only(asks, offer.buyer) },
      asks,
      digest: sha256(
        JSON.stringify([
          contract,
          settings.clauses,
          offer.package,
          price_cents,
          vat_rate,
          currency,
          installments,
          settings.withdrawal_days,
        ])
      ),
      withdrawal_days: settings.withdrawal_days,
      signed: signature && {
        name: signature.name,
        day: signedOn!,
        contract: signature.contract,
        hash: signature.hash,
        payment_url: offer.payment_url,
      },
      withdrawal:
        isInForce &&
        signature?.withdraw_until &&
        signature.withdraw_until >= today
          ? {
              until: signature.withdraw_until,
              statement: withdrawalStatement(offer, signature.name, signedOn!),
            }
          : null,
      cancelled: cancellation && {
        statement: cancellation.statement,
        at: longMoment(new Date(cancelled_at!), timeZone),
        reply_to: cancellation.reply_to,
      },
    },
  };
}

/** One row, or a list of them: it depends on what PostgREST makes of it. */
function onlyOne<Row>(rows: Row | Row[]): Row | null {
  return (Array.isArray(rows) ? rows[0] : rows) ?? null;
}

/** The first time somebody opens it, the team hears about it. */
export async function markViewed(
  db: SupabaseClient,
  found: FoundOffer
): Promise<void> {
  const { offer } = found;
  if (offer.viewed_at || offer.withdrawn_at) return;
  const now = new Date().toISOString();
  const { data, error } = await db
    .from('offers')
    .update({ viewed_at: now, sent_at: offer.sent_at ?? now })
    .eq('id', offer.id)
    .is('viewed_at', null)
    .is('signed_at', null)
    .select('id');
  if (error) throw error;
  if (data.length > 0) await tellTeam(db, found, 'offer_viewed');
}

export async function declineOffer(
  db: SupabaseClient,
  found: FoundOffer
): Promise<void> {
  const { offer, view } = found;
  if (view.status === 'declined') return;
  if (offer.signed_at || offer.withdrawn_at || view.status === 'paid') {
    throw new InputError('offerClosed', undefined, 409);
  }
  const { data, error } = await db
    .from('offers')
    .update({ declined_at: new Date().toISOString() })
    .eq('id', offer.id)
    .is('signed_at', null)
    .is('declined_at', null)
    .select('id');
  if (error) throw error;
  if (data.length > 0) await tellTeam(db, found, 'offer_declined');
}

export interface SignatureRequest {
  digest: unknown;
  buyer: unknown;
  /** The tick for the offer and its contract. */
  accepts: unknown;
  /** The name once more, for the clauses: no tick stands for a signature. */
  approves: unknown;
  ip: string;
  userAgent: string;
}

/** Throws an `InputError` that says why it cannot be signed. */
export async function signOffer(
  db: SupabaseClient,
  found: FoundOffer,
  request: SignatureRequest,
  now: Date = new Date()
): Promise<void> {
  const { offer, view, timeZone } = found;
  if (offer.signed_at) throw new InputError('alreadySigned', undefined, 409);
  if (!canBeSigned(view.status, false)) {
    throw new InputError('offerClosed', undefined, 409);
  }
  if (request.digest !== view.digest) {
    throw new InputError('offerChanged', undefined, 409);
  }
  const typed = only(view.asks, readBuyer(request.buyer));
  const buyer = { ...offer.buyer, ...typed };
  if (view.asks.some((key) => !buyer[key])) throw new InputError('buyerData');
  if (request.accepts !== true) throw new InputError('mustAccept');
  if (view.clauses && !isSameName(request.approves, buyer.name)) {
    throw new InputError('mustApprove');
  }

  const day = zonedDayKey(now, timeZone);
  const filled = fillContract(view.contract, {
    buyer_name: buyer.name,
    buyer_tax_id: buyer.tax_id,
    buyer_address: buyer.address,
    buyer_email: buyer.email,
    buyer_phone: buyer.phone,
    signature_date: longDay(day),
    signature: buyer.name,
  });
  const until = lastWithdrawalDay(day, view.withdrawal_days);
  const t = getT('Contract');
  const { ip, userAgent: device } = request;
  const { name } = buyer;
  // At the foot of it: who, when, from where, the clauses, and until when
  // they can withdraw, which has to be on the copy they keep.
  const note = [
    t('signedBy', { name, at: longMoment(now, timeZone), ip, device }),
    ...(view.clauses ? [t('approved', { name, clauses: view.clauses })] : []),
    ...(until ? [t('withdrawUntil', { day: longDay(until) })] : []),
  ];
  const contract = [withBlanks(filled), note.join('\n')].join('\n\n');
  const signature: Signature = {
    name,
    contract,
    hash: sha256(contract),
    ip,
    user_agent: device,
    withdraw_until: until,
  };

  // `updated_at` moves whenever somebody edits the offer: signed in the
  // meantime, or no longer what they have read, it matches no row.
  const at = now.toISOString();
  const { data, error } = await db
    .from('offers')
    .update({
      signed_at: at,
      signature,
      buyer,
      declined_at: null,
      sent_at: offer.sent_at ?? at,
      viewed_at: offer.viewed_at ?? at,
      updated_at: at,
    })
    .eq('id', offer.id)
    .eq('updated_at', offer.updated_at)
    .is('signed_at', null)
    .is('withdrawn_at', null)
    .select('id');
  if (error) throw error;
  if (data.length === 0) throw new InputError('offerChanged', undefined, 409);
  await tellTeam(db, found, 'offer_signed');
}

/** Only what the form asks for. */
const only = (asks: BuyerField[], buyer: Buyer): Partial<Buyer> =>
  Object.fromEntries(asks.map((key) => [key, buyer[key]]));

const ALERT_TITLE = {
  offer_viewed: 'Offer opened',
  offer_signed: 'Offer signed',
  offer_declined: 'Offer declined',
  offer_cancelled: 'Client withdrew from the contract',
};

export async function tellTeam(
  db: SupabaseClient,
  { offer, client }: Pick<FoundOffer, 'offer' | 'client'>,
  type: keyof typeof ALERT_TITLE
): Promise<void> {
  const { account_id: accountId, contact_id: contactId } = offer;
  await alertAboutContact(db, {
    accountId,
    contactId,
    // Theirs is the page to open once the contact has been deleted.
    ...(!contactId && client && { client }),
    type,
    title: ALERT_TITLE[type],
    detail: offer.package.name,
  });
}
