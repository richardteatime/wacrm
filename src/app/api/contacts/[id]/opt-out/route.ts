import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OUTCOME_TAG } from '@/lib/ai/lead-agent/outcome';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { removeNamedTags } from '@/lib/contacts/named-tag';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';
import {
  liftOptOut,
  OPT_OUT_COLUMNS,
  recordOptOut,
} from '@/lib/whatsapp/opt-out';
import { cancelFlows } from '@/lib/whatsapp/opt-out-inbound';

type Params = { params: Promise<{ id: string }> };

/** The mark as it is now, or 404 for a contact the caller cannot see. */
async function currentState(
  db: SupabaseClient,
  accountId: string,
  contactId: string
) {
  const { data, error } = await db
    .from('contacts')
    .select(OPT_OUT_COLUMNS)
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  return data ? NextResponse.json(data) : contactNotFound();
}

const contactNotFound = () =>
  NextResponse.json(
    { error: getT('LibErrors')('tags.contactNotFound') },
    { status: 404 }
  );

/** POST: they asked us to stop some other way than by writing STOP. */
export async function POST(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('agent');
    const { id: contactId } = await params;
    if (!isUuid(contactId)) return contactNotFound();

    if (await recordOptOut(supabase, { accountId, contactId, via: 'team' })) {
      // Clients can only read flow runs.
      await cancelFlows(supabaseAdmin(), { accountId, contactId });
    }
    return await currentState(supabase, accountId, contactId);
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** DELETE: they want to hear from us again. */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('agent');
    const { id: contactId } = await params;
    if (!isUuid(contactId)) return contactNotFound();

    if (await liftOptOut(supabase, { accountId, contactId })) {
      // Otherwise the lead agent's tag would still say the opposite.
      await removeNamedTags(supabase, {
        accountId,
        contactId,
        names: [OUTCOME_TAG.opted_out],
      });
    }
    return await currentState(supabase, accountId, contactId);
  } catch (error) {
    return toErrorResponse(error);
  }
}
