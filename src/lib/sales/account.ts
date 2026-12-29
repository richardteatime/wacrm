import type { SupabaseClient } from '@supabase/supabase-js';
import { zonedDayKey } from '@/lib/ai/usage-days';
import { usableTimeZone } from '@/lib/whatsapp/sending-rules';
import type { Day } from './days';

export interface SalesAccount {
  currency: string;
  timeZone: string;
  /** Today on the account's calendar, wherever people are. */
  today: Day;
}

export async function loadSalesAccount(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date()
): Promise<SalesAccount> {
  const { data, error } = await db
    .from('accounts')
    .select('default_currency, time_zone')
    .eq('id', accountId)
    .single();
  if (error) throw error;
  const timeZone = usableTimeZone(data.time_zone);
  return {
    currency: data.default_currency,
    timeZone,
    today: zonedDayKey(now, timeZone),
  };
}
