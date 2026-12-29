import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { engineSendText } from '@/lib/flows/meta-send';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';
import { canWriteFreely } from '@/lib/whatsapp/sending-rules';
import { longDay } from './days';
import { InputError, readText } from './input';
import { tellTeam, type FoundOffer } from './offer-page';
import type { Cancellation, Offer } from './offers';
import { withdrawalReceipt } from './withdrawal';
import { dropClientTag } from './write-clients';

// The client withdraws from the contract, on the page they signed it on.
// What they say is kept word for word, the team hears about it, and they are
// owed a receipt.

export interface CancellationRequest {
  /** Where they want the receipt. */
  replyTo: unknown;
  ip: string;
  userAgent: string;
}

/**
 * Saying it twice is saying it once. Throws an `InputError` when it is too
 * late, or when there is nothing to withdraw from.
 */
export async function cancelOffer(
  db: SupabaseClient,
  { offer, client, view, timeZone }: FoundOffer,
  request: CancellationRequest,
  now: Date = new Date()
): Promise<void> {
  if (view.cancelled) return;
  if (!view.withdrawal) {
    const until = offer.signature?.withdraw_until;
    throw until && until < view.today
      ? new InputError('withdrawalOver', { day: longDay(until) }, 409)
      : new InputError('offerClosed', undefined, 409);
  }
  const replyTo = readText(request.replyTo, 300).replace(/\s+/g, ' ');
  if (!isReachable(replyTo)) throw new InputError('replyTo');

  const at = now.toISOString();
  const cancellation: Cancellation = {
    statement: view.withdrawal.statement,
    reply_to: replyTo,
    ip: request.ip,
    user_agent: request.userAgent,
  };
  const { data, error } = await db
    .from('offers')
    .update({ cancelled_at: at, cancellation, updated_at: at })
    .eq('id', offer.id)
    .is('cancelled_at', null)
    .select('id');
  if (error) throw error;
  if (data.length === 0) return;

  const cancelled = { ...offer, cancelled_at: at, cancellation };
  await tellTeam(db, { offer: cancelled, client }, 'offer_cancelled');
  const { account_id: accountId, contact_id: contactId } = offer;
  if (contactId) {
    await dropClientTag(db, { accountId, contactId }).catch((err) =>
      console.error('[sales] still tagged as a client:', err)
    );
  }
  // They need not wait for WhatsApp to know that it is done.
  after(() =>
    sendReceipt(db, cancelled, timeZone).catch((err) =>
      console.error('[sales] receipt of a withdrawal not sent:', err)
    )
  );
}

const PHONE_DIGITS = 8;

/** Something to write to. Whether it is right, only they know. */
function isReachable(replyTo: string): boolean {
  return (
    /\S@\S/.test(replyTo) || normalizePhone(replyTo).length >= PHONE_DIGITS
  );
}

/** With or without the country in front. */
function isNumberOf(replyTo: string, phone: string | null): boolean {
  const digits = normalizePhone(replyTo).replace(/^0+/, '');
  return (
    !replyTo.includes('@') &&
    digits.length >= PHONE_DIGITS &&
    normalizePhone(phone ?? '').endsWith(digits)
  );
}

/**
 * In the chat, as long as WhatsApp takes our own words there. That settles it
 * for whoever wants it on that number; for the others the offer says that it
 * is still to be sent, and where.
 */
async function sendReceipt(
  db: SupabaseClient,
  offer: Offer,
  timeZone: string
): Promise<void> {
  const { id, account_id: accountId, contact_id: contactId } = offer;
  if (!contactId) return;
  const { data: chat, error } = await db
    .from('conversations')
    .select('id, user_id, last_inbound_at, contact:contacts(phone)')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .maybeSingle();
  if (error) throw error;
  if (!chat || !canWriteFreely(chat.last_inbound_at)) return;
  await engineSendText({
    accountId,
    userId: chat.user_id,
    conversationId: chat.id,
    contactId,
    text: withdrawalReceipt(offer, timeZone),
  });
  const contact = chat.contact as unknown as { phone: string | null } | null;
  if (!isNumberOf(offer.cancellation!.reply_to, contact?.phone ?? null)) return;
  const sent = await db
    .from('offers')
    .update({ receipt_sent_at: new Date().toISOString() })
    .eq('id', id);
  if (sent.error) throw sent.error;
}
