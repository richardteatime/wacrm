import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { retireLeadAgent } from '@/lib/ai/lead-agent/takeover';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { addNamedTag } from '@/lib/contacts/named-tag';
import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';
import { getT } from '@/lib/i18n/translate';
import { loadSalesAccount } from './account';
import { notFound, readId, type Member } from './api';
import { missingFields } from './contract';
import type { Day } from './days';
import {
  asFields,
  InputError,
  readDay,
  readInteger,
  readLink,
  readPastDay,
  readText,
} from './input';
import { takeBackOthers } from './offer-page';
import { offerContract } from './offer-text';
import { readBuyer, type Offer } from './offers';
import { MAX_PRICE_CENTS, type PackageContent } from './packages';
import { MAX_INSTALLMENTS, planPayments } from './payments';
import { loadSalesSettings } from './settings';

// An offer, from the first draft to the day it is paid. The contact reads
// and signs it in ./offer-page.

export const CLIENT_TAG = getT('LeadTags')('client');

const conflict = (key: string) => new InputError(key, undefined, 409);

/** What people type in, for a new one and for one that changes. */
function readOffer(fields: Record<string, unknown>, today: Day) {
  const validUntil = readDay(fields.valid_until, 'validUntil');
  if (validUntil < today) throw new InputError('validUntil');
  return {
    price_cents: readInteger(fields.price_cents, {
      min: 0,
      max: MAX_PRICE_CENTS,
      key: 'price',
    }),
    installments: readInteger(fields.installments, {
      min: 1,
      max: MAX_INSTALLMENTS,
      key: 'installments',
    }),
    valid_until: validUntil,
    message: readText(fields.message, 2000) || null,
    payment_url: readLink(fields.payment_url, 'paymentLink'),
    buyer: readBuyer(fields.buyer),
  };
}

/** The package as it is today, to keep with the offer. */
async function copyPackage(
  { db, accountId }: Member,
  id: unknown
): Promise<PackageContent> {
  const { data, error } = await db
    .from('packages')
    .select('content')
    .eq('id', readId(id))
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw notFound();
  return data.content as PackageContent;
}

/** What the account says of every offer: 2,500 of what, plus which VAT. */
async function loadTerms({ db, accountId }: Member) {
  const [{ currency, today }, { vat_rate }] = await Promise.all([
    loadSalesAccount(db, accountId),
    loadSalesSettings(db, accountId),
  ]);
  return { today, terms: { currency, vat_rate } };
}

/** 2026-014, after 2026-013. */
async function nextNumber(
  db: SupabaseClient,
  accountId: string,
  year: string
): Promise<string> {
  const { data, error } = await db
    .from('offers')
    .select('number')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  const taken = data
    .map(({ number }) => String(number).split('-'))
    .filter(([ofYear]) => ofYear === year)
    .map(([, count]) => Number(count));
  return `${year}-${String(Math.max(0, ...taken) + 1).padStart(3, '0')}`;
}

export async function createOffer(
  member: Member,
  body: unknown
): Promise<{ id: string }> {
  const { db, accountId, userId } = member;
  const fields = asFields(body);
  const contactId = readId(fields.contact_id);
  const [{ today, terms }, contact, content] = await Promise.all([
    loadTerms(member),
    db
      .from('contacts')
      .select('id')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle(),
    copyPackage(member, fields.package_id),
  ]);
  if (contact.error) throw contact.error;
  if (!contact.data) throw notFound();

  const offer = {
    account_id: accountId,
    contact_id: contactId,
    created_by: userId,
    token: randomBytes(24).toString('base64url'),
    package: content,
    ...terms,
    ...readOffer(fields, today),
  };
  // Every miss means a colleague was faster and took the number, so the misses
  // end when they do.
  for (let attempt = 0; attempt < 30; attempt++) {
    const number = await nextNumber(db, accountId, today.slice(0, 4));
    const { data, error } = await db
      .from('offers')
      .insert({ ...offer, number })
      .select('id')
      .single();
    if (!error) return { id: data.id };
    if (!isUniqueViolation(error)) throw error;
  }
  throw new Error('no free number for the offer');
}

async function loadOffer(
  { db, accountId }: Member,
  id: string
): Promise<{ offer: Offer; isPaid: boolean }> {
  const [offer, client] = await Promise.all([
    db
      .from('offers')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle(),
    db.from('clients').select('id').eq('offer_id', id).maybeSingle(),
  ]);
  if (offer.error) throw offer.error;
  if (client.error) throw client.error;
  if (!offer.data) throw notFound();
  return {
    offer: { ...offer.data, vat_rate: Number(offer.data.vat_rate) } as Offer,
    isPaid: Boolean(client.data),
  };
}

/**
 * Until it is signed. The link stays the same, and whoever was about to sign
 * what it said before has to read it again.
 */
export async function editOffer(
  member: Member,
  id: string,
  body: unknown
): Promise<void> {
  const fields = asFields(body);
  const [{ offer, isPaid }, { today, terms }] = await Promise.all([
    loadOffer(member, id),
    loadTerms(member),
  ]);
  if (isPaid) throw conflict('alreadyPaid');
  if (offer.withdrawn_at) throw conflict('offerClosed');

  const { data, error } = await member.db
    .from('offers')
    .update({
      ...terms,
      ...readOffer(fields, today),
      // Without one, the package stays as it was in the offer.
      ...(fields.package_id !== undefined && {
        package: await copyPackage(member, fields.package_id),
      }),
      // They said no to something else.
      declined_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .is('signed_at', null)
    .select('id');
  if (error) throw error;
  if (data.length === 0) throw conflict('alreadySigned');
}

/** Somebody has given them the link. From here on people follow the lead. */
export async function markOfferSent(member: Member, id: string): Promise<void> {
  const { db, accountId } = member;
  const [{ offer }, { today }, settings] = await Promise.all([
    loadOffer(member, id),
    loadSalesAccount(db, accountId),
    loadSalesSettings(db, accountId),
  ]);
  if (offer.sent_at) return;
  if (offer.withdrawn_at) throw conflict('offerClosed');
  if (offer.valid_until < today) throw conflict('offerExpired');
  const missing = missingFields(offerContract(offer, settings, today));
  if (missing.length > 0) {
    const t = getT('Sales.fields');
    const fields = new Intl.ListFormat(APP_FORMAT_LOCALE).format(
      missing.map((field) => t(field))
    );
    throw new InputError('contractIncomplete', { fields });
  }

  const { error } = await db
    .from('offers')
    .update({ sent_at: new Date().toISOString() })
    .eq('id', id)
    .is('sent_at', null);
  if (error) throw error;
  const contactId = offer.contact_id;
  if (contactId) await retireLeadAgent(db, { accountId, contactId });
}

/**
 * The link says that the offer is no longer there. Of one they have signed,
 * only whoever says so in `body`: on their screen it may still be open.
 */
export async function withdrawOffer(
  member: Member,
  id: string,
  body: unknown
): Promise<void> {
  const { offer, isPaid } = await loadOffer(member, id);
  if (isPaid) throw conflict('alreadyPaid');
  if (offer.cancelled_at) throw conflict('offerClosed');
  if (offer.withdrawn_at) return;
  const now = new Date().toISOString();
  const taken = member.db
    .from('offers')
    .update({ withdrawn_at: now, updated_at: now })
    .eq('id', id);
  const { data, error } = await (
    asFields(body).signed === true ? taken : taken.is('signed_at', null)
  ).select('id');
  if (error) throw error;
  if (data.length === 0) throw conflict('alreadySigned');
}

/** Somebody has given them the receipt of their withdrawal. */
export async function markReceiptSent(
  member: Member,
  id: string
): Promise<void> {
  const { offer } = await loadOffer(member, id);
  if (!offer.cancelled_at) throw conflict('offerClosed');
  if (offer.receipt_sent_at) return;
  const { error } = await member.db
    .from('offers')
    .update({ receipt_sent_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

/** One that nobody has seen leaves no trace. */
export async function deleteDraft(member: Member, id: string): Promise<void> {
  const { offer, isPaid } = await loadOffer(member, id);
  if (offer.sent_at || offer.signed_at || isPaid) throw conflict('notDraft');
  const { error } = await member.db
    .from('offers')
    .delete()
    .eq('id', id)
    .is('sent_at', null);
  if (error) throw error;
}

/**
 * The first instalment is in: they are a client from that day. A second time
 * gives back the client there already is. With `updated_at`, only if the
 * offer is still what whoever says so has on their screen.
 */
export async function payOffer(
  member: Member,
  id: string,
  body: unknown
): Promise<{ client_id: string }> {
  const { db, accountId } = member;
  const { paid_on, updated_at } = asFields(body);
  const [{ offer, isPaid }, { today }] = await Promise.all([
    loadOffer(member, id),
    loadSalesAccount(db, accountId),
  ]);
  if (offer.cancelled_at || offer.withdrawn_at) throw conflict('offerClosed');
  if (updated_at !== undefined && updated_at !== offer.updated_at) {
    throw conflict('changedMeanwhile');
  }
  const paidOn = readPastDay(paid_on ?? today, today);
  const payments = planPayments(
    offer.price_cents,
    offer.installments,
    paidOn
  ).map((payment, i) => ({ ...payment, paid_on: i === 0 ? paidOn : null }));
  const { data: clientId, error } = await db.rpc('start_client', {
    p_account_id: accountId,
    p_offer_id: id,
    p_started_on: paidOn,
    p_payments: payments,
    p_updated_at: offer.updated_at,
  });
  if (error) throw error;
  // The instalments are those of the offer as it was a moment ago.
  if (!clientId) throw conflict('changedMeanwhile');

  if (!isPaid && !offer.signed_at) await takeBackOthers(db, offer);
  const contactId = offer.contact_id;
  if (contactId) {
    await retireLeadAgent(db, { accountId, contactId });
    try {
      await addNamedTag(db, { accountId, contactId, name: CLIENT_TAG });
    } catch (err) {
      console.error('[sales] client without their tag:', err);
    }
  }
  return { client_id: clientId };
}
