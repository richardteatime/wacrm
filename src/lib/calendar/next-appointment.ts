import type { SupabaseClient } from '@supabase/supabase-js';

// Apart from the rest of the calendar, which only the server can load.

export interface Appointment {
  id: string;
  starts_at: string;
  status: 'requested' | 'booked' | 'no_show';
}

const COLUMNS = 'id, starts_at, status';

/** The next call with this contact, if there is one. */
export async function nextAppointment(
  db: SupabaseClient,
  contactId: string,
  now: Date = new Date()
): Promise<Appointment | null> {
  const { data, error } = await db
    .from('appointments')
    .select(COLUMNS)
    .eq('contact_id', contactId)
    .neq('status', 'cancelled')
    .gte('starts_at', now.toISOString())
    .order('starts_at')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as Appointment | null;
}

/** How long after its time there is still something to say about a call. */
export const RECENT_CALL_MS = 3 * 86_400_000;

/** The next call with this contact, or else the last one of these days. */
export async function currentAppointment(
  db: SupabaseClient,
  contactId: string,
  now: Date = new Date()
): Promise<Appointment | null> {
  const { data, error } = await db
    .from('appointments')
    .select(COLUMNS)
    .eq('contact_id', contactId)
    .neq('status', 'cancelled')
    .gte('starts_at', new Date(now.getTime() - RECENT_CALL_MS).toISOString())
    .order('starts_at');
  if (error) throw error;
  const calls = data as Appointment[];
  const next = calls.find((call) => new Date(call.starts_at) > now);
  // One that was never confirmed did not take place either way.
  const last = calls.filter((call) => call.status !== 'requested').at(-1);
  return next ?? last ?? null;
}

/** When the call was that they missed, unless they have another one since. */
export async function missedCall(
  db: SupabaseClient,
  contactId: string
): Promise<string | null> {
  const { data, error } = await db
    .from('appointments')
    .select(COLUMNS)
    .eq('contact_id', contactId)
    .neq('status', 'cancelled')
    .order('starts_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.status === 'no_show' ? data.starts_at : null;
}
