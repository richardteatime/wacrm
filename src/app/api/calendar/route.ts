import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  CalendarError,
  fetchFreeTimes,
  parseBookingUrl,
} from '@/lib/calendar/calcom';
import { openCalendarSecret } from '@/lib/calendar/webhook';
import { getT } from '@/lib/i18n/translate';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { encrypt } from '@/lib/whatsapp/encryption';

const t = getT('Api');

interface CalendarRow {
  booking_url: string | null;
  calendar_secret: string | null;
}

/** The page people book on, and what to type in Cal.com's webhook. */
function describe(accountId: string, row: CalendarRow) {
  return {
    booking_url: row.booking_url,
    webhook_path: `/api/calendar/webhook/${accountId}`,
    webhook_secret: openCalendarSecret(row.calendar_secret),
  };
}

const badRequest = (error: string) =>
  NextResponse.json({ error }, { status: 400 });

/** GET /api/calendar (admin+) */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin');
    const { data, error } = await supabase
      .from('accounts')
      .select('booking_url, calendar_secret')
      .eq('id', accountId)
      .single();
    if (error) throw error;
    return NextResponse.json(describe(accountId, data));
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

    const { data: current, error: readErr } = await supabase
      .from('accounts')
      .select('calendar_secret')
      .eq('id', accountId)
      .single();
    if (readErr) throw readErr;
    // Kept as long as we can read it: it is already typed in Cal.com.
    const secret = openCalendarSecret(current.calendar_secret)
      ? current.calendar_secret
      : encrypt(randomBytes(24).toString('hex'));
    const row = { booking_url: page?.url ?? null, calendar_secret: secret };
    const { error } = await supabase
      .from('accounts')
      .update(row)
      .eq('id', accountId);
    if (error) throw error;
    return NextResponse.json({
      ...describe(accountId, row),
      free_times: freeTimes,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
