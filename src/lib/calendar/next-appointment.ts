import type { SupabaseClient } from '@supabase/supabase-js';

// Apart from the rest of the calendar, which only the server can load.

export interface Appointment {
  id: string;
  starts_at: string;
  status: 'requested' | 'booked';
}

/** The next call with this contact, if there is one. */
export async function nextAppointment(
  db: SupabaseClient,
  contactId: string,
  now: Date = new Date()
): Promise<Appointment | null> {
  const { data, error } = await db
    .from('appointments')
    .select('id, starts_at, status')
    .eq('contact_id', contactId)
    .neq('status', 'cancelled')
    .gte('starts_at', now.toISOString())
    .order('starts_at')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data as Appointment | null;
}
