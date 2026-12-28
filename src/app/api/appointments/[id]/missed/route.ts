import { NextResponse } from 'next/server';
import {
  loadPastCall,
  planMissedCall,
  reportMissedCall,
  type PastCall,
} from '@/lib/ai/lead-agent/missed-call';
import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';

type Params = { params: Promise<{ id: string }> };

/** Clients can only read appointments, so it takes the admin client. */
async function forPastCall(
  { params }: Params,
  respond: (call: PastCall) => Promise<unknown>
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const call = isUuid(id)
      ? await loadPastCall(supabaseAdmin(), accountId, 'id', id)
      : null;
    if (call) return NextResponse.json(await respond(call));
    const error = getT('Api')('appointments.notPast');
    return NextResponse.json({ error }, { status: 404 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** GET: what would happen, to say it before they confirm. */
export async function GET(_request: Request, context: Params) {
  return forPastCall(context, (call) => planMissedCall(supabaseAdmin(), call));
}

/** POST: the contact did not show up for this call. */
export async function POST(_request: Request, context: Params) {
  return forPastCall(context, async (call) => {
    await reportMissedCall(supabaseAdmin(), call);
    return { ok: true };
  });
}
