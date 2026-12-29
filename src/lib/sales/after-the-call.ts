import type { SupabaseClient } from '@supabase/supabase-js';

/** They have an offer to decide on, or have bought: people see to them. */
export async function hasOffer(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<boolean> {
  const [offers, clients] = await Promise.all([
    db
      .from('offers')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .not('sent_at', 'is', null)
      .is('withdrawn_at', null)
      .limit(1),
    db
      .from('clients')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .limit(1),
  ]);
  if (offers.error) throw offers.error;
  if (clients.error) throw clients.error;
  return offers.data.length > 0 || clients.data.length > 0;
}
