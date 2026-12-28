import {
  loadPastCall,
  reportMissedCall,
} from '@/lib/ai/lead-agent/missed-call';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  isSignedByCalendar,
  parseCalendarEvent,
  parseNoShow,
} from '@/lib/calendar/calcom';
import { applyCalendarEvent, openCalendarSecret } from '@/lib/calendar/webhook';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';

const MAX_BODY_BYTES = 256 * 1024;

const fail = (error: string, status: number) =>
  Response.json({ ok: false, error }, { status });

/**
 * POST /api/calendar/webhook/[accountId]: what Cal.com says about the calls
 * booked, moved, cancelled and missed on its side. Public, so every request
 * must be signed with the secret shown in Settings.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> }
) {
  const { accountId } = await params;
  if (!isUuid(accountId)) return fail('invalid_signature', 401);
  const rawBody = await readCappedBody(request, MAX_BODY_BYTES);
  if (rawBody === null) return fail('payload_too_large', 413);
  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('accounts')
      .select('calendar_secret')
      .eq('id', accountId)
      .maybeSingle();
    if (error) throw error;
    const secret = openCalendarSecret(data?.calendar_secret ?? null);
    const signature = request.headers.get('x-cal-signature-256');
    if (!secret || !isSignedByCalendar(rawBody, signature, secret)) {
      return fail('invalid_signature', 401);
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return fail('invalid_body', 400);
    }
    const event = parseCalendarEvent(body);
    if (event) await applyCalendarEvent(db, accountId, event);
    const uid = parseNoShow(body);
    const missed =
      uid && (await loadPastCall(db, accountId, 'external_id', uid));
    if (missed) await reportMissedCall(db, missed);
    return Response.json({ ok: true });
  } catch (err) {
    console.error('[calendar webhook]', err);
    return fail('retry_later', 503);
  }
}
