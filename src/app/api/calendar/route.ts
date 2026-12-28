import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  CalendarError,
  fetchFreeTimes,
  parseBookingUrl,
} from '@/lib/calendar/calcom';
import { loadCalendarSecret } from '@/lib/calendar/webhook';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { encrypt } from '@/lib/whatsapp/encryption';

const t = getT('Api');

/** The page people book on, and what to type in Cal.com's webhook. */
function describe(
  accountId: string,
  bookingUrl: string | null,
  secret: string | null
) {
  return {
    booking_url: bookingUrl,
    webhook_path: `/api/calendar/webhook/${accountId}`,
    webhook_secret: secret,
  };
}

const badRequest = (error: string) =>
  NextResponse.json({ error }, { status: 400 });

/** GET /api/calendar (admin+) */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const [{ data, error }, secret] = await Promise.all([
      supabase
        .from('accounts')
        .select('booking_url')
        .eq('id', accountId)
        .single(),
      loadCalendarSecret(supabaseAdmin(), accountId),
    ]);
    if (error) throw error;
    return NextResponse.json(describe(accountId, data.booking_url, secret));
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PUT /api/calendar (admin+): { booking_url }. Saved only once Cal.com has
 * shown us its free times; an empty link turns bookings off.
 */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(
      `admin:calendar:${userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = await request.json().catch(() => null);
    const link =
      typeof body?.booking_url === 'string' ? body.booking_url.trim() : '';
    const page = link ? parseBookingUrl(link) : null;
    if (link && !page) return badRequest(t('calendar.badLink'));

    let freeTimes = 0;
    if (page) {
      try {
        freeTimes = (await fetchFreeTimes(page, new Date())).length;
      } catch (err) {
        if (!(err instanceof CalendarError)) throw err;
        return err.failure === 'refused'
          ? badRequest(t('calendar.notFound'))
          : NextResponse.json(
              { error: t('calendar.unreachable') },
              { status: 502 }
            );
      }
    }

    const db = supabaseAdmin();
    // Kept as long as we can read it: it is already typed in Cal.com.
    let secret = await loadCalendarSecret(db, accountId);
    if (!secret) {
      secret = randomBytes(24).toString('hex');
      const { error } = await db
        .from('calendar_secrets')
        .upsert(
          { account_id: accountId, secret: encrypt(secret) },
          { onConflict: 'account_id' }
        );
      if (error) throw error;
    }
    const bookingUrl = page?.url ?? null;
    const { error } = await supabase
      .from('accounts')
      .update({ booking_url: bookingUrl })
      .eq('id', accountId);
    if (error) throw error;
    return NextResponse.json({
      ...describe(accountId, bookingUrl, secret),
      free_times: freeTimes,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
