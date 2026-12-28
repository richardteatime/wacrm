import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid } from '@/lib/api/v1/pagination';
import { findExistingContact } from '@/lib/contacts/dedupe';
import { removeNamedTags } from '@/lib/contacts/named-tag';
import { decrypt } from '@/lib/whatsapp/encryption';
import { announceCall, BOOKED_TAG, setCallTag } from './appointments';
import type { CalendarEvent } from './calcom';
import { nextAppointment } from './next-appointment';

/**
 * What signs the events Cal.com sends for this account, or null when it is
 * missing or unreadable. `db` must be the service role: nobody else may read it.
 */
export async function loadCalendarSecret(
  db: SupabaseClient,
  accountId: string
): Promise<string | null> {
  const { data, error } = await db
    .from('calendar_secrets')
    .select('secret')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  try {
    return decrypt(data.secret);
  } catch {
    return null;
  }
}

interface Call {
  id: string;
  contact_id: string;
  external_id: string | null;
  starts_at: string;
  status: CalendarEvent['status'] | 'no_show';
  booked_by: 'agent' | 'contact';
}
const CALL_COLUMNS =
  'id, contact_id, external_id, starts_at, status, booked_by';

/**
 * Record what Cal.com says about a call. Nothing to record when it is with
 * somebody the CRM does not know. The same event can come twice, late, or
 * before the answer to our own booking.
 */
export async function applyCalendarEvent(
  db: SupabaseClient,
  accountId: string,
  event: CalendarEvent
): Promise<void> {
  let known = await findCall(db, accountId, event);
  if (known?.status === 'cancelled') return;
  // Missed is how it ended, unless they book it again for another time.
  if (known?.status === 'no_show' && known.external_id === event.uid) return;
  if (event.status === 'cancelled') {
    // A call that was moved goes by its new uid: the old one means nothing.
    if (known?.external_id === event.uid) {
      await cancelCall(db, accountId, known);
    }
    return;
  }

  const contactId =
    known?.contact_id ?? (await findContact(db, accountId, event));
  if (!contactId) return;
  // Asked for by the agent and never confirmed, then booked by hand.
  known ??= await findCallAt(db, contactId, event.start);

  const moved =
    known !== null && Date.parse(known.starts_at) !== Date.parse(event.start);
  const wasBooked = known?.status === 'booked' && !moved;
  const status = wasBooked ? 'booked' : event.status;
  const fields = {
    external_id: event.uid,
    starts_at: event.start,
    status,
    updated_at: new Date().toISOString(),
  };
  const { error } = known
    ? await db.from('appointments').update(fields).eq('id', known.id)
    : await db.from('appointments').insert({
        ...fields,
        account_id: accountId,
        contact_id: contactId,
        booked_by: 'contact',
      });
  if (error) throw error;
  if (status !== 'booked') return;

  await setCallTag(db, { accountId, contactId }, BOOKED_TAG);
  // What the agent booked is told with the rest of its conversation.
  const byAgent = known?.booked_by === 'agent' && !moved;
  if (!wasBooked && !byAgent) {
    const { start } = event;
    await announceCall(db, 'appointment_booked', {
      accountId,
      contactId,
      start,
    });
  }
}

async function cancelCall(
  db: SupabaseClient,
  accountId: string,
  call: Call
): Promise<void> {
  const { error } = await db
    .from('appointments')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', call.id);
  if (error) throw error;
  const contactId = call.contact_id;
  if (!(await nextAppointment(db, contactId))) {
    await removeNamedTags(db, { accountId, contactId, names: [BOOKED_TAG] });
  }
  await announceCall(db, 'appointment_cancelled', {
    accountId,
    contactId,
    start: call.starts_at,
  });
}

/** By Cal.com's uid, by that of the call it moves, or by our reference. */
async function findCall(
  db: SupabaseClient,
  accountId: string,
  { uid, previousUid, reference }: CalendarEvent
): Promise<Call | null> {
  const calls = () =>
    db.from('appointments').select(CALL_COLUMNS).eq('account_id', accountId);
  const attempts = [
    calls().eq('external_id', uid),
    previousUid &&
      calls().eq('external_id', previousUid).neq('status', 'cancelled'),
    // Only until we know the uid: a moved call keeps its reference.
    isUuid(reference ?? '') &&
      calls().eq('id', reference).is('external_id', null),
  ];
  for (const attempt of attempts) {
    if (!attempt) continue;
    const { data, error } = await attempt.maybeSingle();
    if (error) throw error;
    if (data) return data as Call;
  }
  return null;
}

async function findCallAt(
  db: SupabaseClient,
  contactId: string,
  start: string
): Promise<Call | null> {
  const { data, error } = await db
    .from('appointments')
    .select(CALL_COLUMNS)
    .eq('contact_id', contactId)
    .eq('starts_at', start)
    .neq('status', 'cancelled')
    .maybeSingle();
  if (error) throw error;
  return data as Call | null;
}

async function findContact(
  db: SupabaseClient,
  accountId: string,
  { phones, emails }: CalendarEvent
): Promise<string | null> {
  for (const phone of phones) {
    const contact = await findExistingContact(db, accountId, phone);
    if (contact) return contact.id;
  }
  for (const email of emails) {
    const { data, error } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .ilike('email', email.replace(/[\\%_]/g, '\\$&'))
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    if (data) return data.id;
  }
  return null;
}
