import type { SupabaseClient } from '@supabase/supabase-js';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { addNamedTag, removeNamedTags } from '@/lib/contacts/named-tag';
import { getT } from '@/lib/i18n/translate';
import { alertAboutContact } from '@/lib/notifications/contact-alert';
import { normalizePhone } from '@/lib/whatsapp/phone-utils';
import { usableTimeZone } from '@/lib/whatsapp/sending-rules';
import {
  CalendarError,
  createBooking,
  fetchFreeTimes,
  parseBookingUrl,
  type BookingPage,
} from './calcom';
import { callTime, sayTwoTimes } from './openings';

// The calls the CRM knows of (migrations 080 and 087).

const tTag = getT('LeadTags');

/** On every contact with a call booked, for filters and automations. */
export const BOOKED_TAG = tTag('booked');
/** On who did not show up for the last one. */
export const MISSED_TAG = tTag('missed');

/** One of the two above in place of the other. */
export async function setCallTag(
  db: SupabaseClient,
  contact: { accountId: string; contactId: string },
  name: string
): Promise<void> {
  const { accountId, contactId } = contact;
  const other = name === BOOKED_TAG ? MISSED_TAG : BOOKED_TAG;
  await removeNamedTags(db, { accountId, contactId, names: [other] });
  await addNamedTag(db, { accountId, contactId, name });
}

export interface AccountCalendar {
  page: BookingPage;
  timeZone: string;
}

/** Null when the account has no booking page. */
export async function loadCalendar(
  db: SupabaseClient,
  accountId: string
): Promise<AccountCalendar | null> {
  const { data, error } = await db
    .from('accounts')
    .select('booking_url, time_zone')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw error;
  const page = parseBookingUrl(data?.booking_url ?? '');
  return page && { page, timeZone: usableTimeZone(data?.time_zone) };
}

/**
 * Two free times in words, to put in a template. Without a calendar, or if
 * it does not answer, the usual ones as a question.
 */
export async function offerTwoTimes(
  db: SupabaseClient,
  accountId: string,
  language = ''
): Promise<string> {
  const now = new Date();
  const calendar = await loadCalendar(db, accountId);
  const openings = calendar
    ? await fetchFreeTimes(calendar.page, now).catch(() => [])
    : [];
  const timeZone = usableTimeZone(calendar?.timeZone);
  return sayTwoTimes(openings, now, timeZone, language);
}

export interface CallRequest {
  accountId: string;
  contactId: string;
  /** One of the free times. */
  start: string;
  name: string | null;
  email: string;
}

export type CallResult =
  | { status: 'booked' }
  /** Someone else took it: these are free now. */
  | { status: 'taken'; openings: string[] }
  /** Only a person can tell, or make it happen. */
  | { status: 'unconfirmed' };

/**
 * Book a call for a contact. The row goes in first and says `requested`
 * until Cal.com confirms, so whatever breaks in between is never tried a
 * second time.
 */
export async function bookCall(
  db: SupabaseClient,
  calendar: AccountCalendar,
  request: CallRequest
): Promise<CallResult> {
  const { accountId, contactId, start, name, email } = request;
  const contact = await db
    .from('contacts')
    .select('phone')
    .eq('id', contactId)
    .maybeSingle();
  if (contact.error) throw contact.error;
  const digits = normalizePhone(contact.data?.phone ?? '');
  const phone = digits ? `+${digits}` : null;

  const { data: row, error } = await db
    .from('appointments')
    .insert({
      account_id: accountId,
      contact_id: contactId,
      starts_at: start,
      booked_by: 'agent',
    })
    .select('id')
    .single();
  // Asked for already, and nobody knows how that went.
  if (isUniqueViolation(error)) return { status: 'unconfirmed' };
  if (error) throw error;

  try {
    const { uid, confirmed } = await createBooking(calendar.page, {
      start,
      name: name || phone || 'WhatsApp',
      email,
      phone,
      timeZone: calendar.timeZone,
      reference: row.id,
    });
    // The call exists whatever happens here. The webhook says it again.
    const saved = await db
      .from('appointments')
      .update({
        external_id: uid,
        updated_at: new Date().toISOString(),
        ...(confirmed && { status: 'booked' }),
      })
      .eq('id', row.id);
    if (saved.error) console.error('[calendar] uid not saved:', saved.error);
    return { status: confirmed ? 'booked' : 'unconfirmed' };
  } catch (err) {
    console.error('[calendar] call not booked:', row.id, err);
    if (err instanceof CalendarError && err.failure === 'refused') {
      const openings = await fetchFreeTimes(calendar.page, new Date()).catch(
        () => null
      );
      if (openings && !openings.includes(start)) {
        const undone = await db.from('appointments').delete().eq('id', row.id);
        if (undone.error) throw undone.error;
        return { status: 'taken', openings };
      }
    }
    return { status: 'unconfirmed' };
  }
}

/** Tell people about a call. Best effort, like every alert. */
export async function announceCall(
  db: SupabaseClient,
  type: 'appointment_booked' | 'appointment_cancelled',
  call: { accountId: string; contactId: string; start: string }
): Promise<void> {
  const { accountId, contactId, start } = call;
  const { data } = await db
    .from('accounts')
    .select('time_zone')
    .eq('id', accountId)
    .maybeSingle();
  await alertAboutContact(db, {
    accountId,
    contactId,
    type,
    title: type === 'appointment_booked' ? 'Call booked' : 'Call cancelled',
    detail: callTime(start, usableTimeZone(data?.time_zone)),
  });
}
