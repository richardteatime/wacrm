import type { SupabaseClient } from '@supabase/supabase-js';
import { zonedDayKey, zonedDayStart } from '@/lib/ai/usage-days';
import {
  isValidTimeZone,
  isWithinTimeWindow,
  minutesInTimeZone,
} from '@/lib/automations/time-of-day';
import { getT } from '@/lib/i18n/translate';
import { notifyDailyLimit } from '@/lib/notifications/sending-alerts';

// What automatic messages respect besides the STOP: the hours they may go
// out in and how many templates a day (migration 079).

export interface SendingRules {
  timeZone: string;
  /** Local "HH:MM", from included and to excluded. Equal: all day. */
  from: string;
  to: string;
  /** Templates a day, null for no limit. */
  dailyTemplateCap: number | null;
  /** The one message that answers a STOP, null for silence. */
  optOutReply: string | null;
}

export const DEFAULT_SENDING_RULES: SendingRules = {
  timeZone: 'Europe/Rome',
  from: '08:30',
  to: '21:00',
  dailyTemplateCap: null,
  optOutReply: null,
};

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

/** `accounts.time_zone`, or the default when it cannot be used. */
export function usableTimeZone(raw: unknown): string {
  return isValidTimeZone(raw) ? raw : DEFAULT_SENDING_RULES.timeZone;
}

export async function loadSendingRules(
  db: SupabaseClient,
  accountId: string
): Promise<SendingRules> {
  const { data, error } = await db
    .from('accounts')
    .select('time_zone, send_from, send_to, daily_template_cap, opt_out_reply')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_SENDING_RULES;
  return {
    timeZone: usableTimeZone(data.time_zone),
    // Postgres adds the seconds.
    from: String(data.send_from ?? DEFAULT_SENDING_RULES.from).slice(0, 5),
    to: String(data.send_to ?? DEFAULT_SENDING_RULES.to).slice(0, 5),
    dailyTemplateCap: data.daily_template_cap ?? null,
    optOutReply: data.opt_out_reply?.trim() || null,
  };
}

type Hours = Pick<SendingRules, 'timeZone' | 'from' | 'to'>;

export function isWithinHours(rules: Hours, now: Date): boolean {
  if (rules.from === rules.to) return true;
  return isWithinTimeWindow(`${rules.from}-${rules.to}`, now, rules.timeZone);
}

/** `now` when the hours allow it, otherwise the next time they do. */
export function nextOpening(rules: Hours, now: Date): Date {
  if (isWithinHours(rules, now)) return now;
  const [hour, minute] = rules.from.split(':').map(Number);
  const opens = hour * 60 + minute;
  const wait =
    (opens - minutesInTimeZone(now, rules.timeZone) + DAY_MINUTES) %
    DAY_MINUTES;
  const thisMinute = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  const at = new Date(thisMinute + wait * MINUTE_MS);
  // Off by an hour when the clocks change in between. Not corrected if that
  // lands on an hour the change skips.
  const drift =
    ((minutesInTimeZone(at, rules.timeZone) - opens + DAY_MINUTES * 1.5) %
      DAY_MINUTES) -
    DAY_MINUTES / 2;
  const corrected = new Date(at.getTime() - drift * MINUTE_MS);
  return isWithinHours(rules, corrected) ? corrected : at;
}

/** The first moment of tomorrow's hours, when the daily limit starts over. */
export function nextDayOpening(rules: Hours, now: Date): Date {
  const [y, m, d] = zonedDayKey(now, rules.timeZone).split('-').map(Number);
  const tomorrow = new Date(Date.UTC(y, m - 1, d + 1))
    .toISOString()
    .slice(0, 10);
  return nextOpening(rules, zonedDayStart(tomorrow, rules.timeZone));
}

/** Nothing was sent, but it may be from `until` on. */
export class NotYetError extends Error {
  constructor(
    message: string,
    readonly until: Date
  ) {
    super(message);
    this.name = 'NotYetError';
  }
}

/** Throws `NotYetError` outside the hours. For what nobody is waiting for. */
export async function assertWithinHours(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date()
): Promise<void> {
  const rules = await loadSendingRules(db, accountId);
  if (isWithinHours(rules, now)) return;
  throw new NotYetError(
    getT('LibErrors')('send.outsideHours'),
    nextOpening(rules, now)
  );
}

/**
 * Throws `NotYetError` once automations and the agent have sent the day's
 * templates. Sends happening at the same instant may go slightly over: the
 * limit protects the number and the bill, it is not an accounting rule.
 */
export async function assertUnderDailyLimit(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date()
): Promise<void> {
  const rules = await loadSendingRules(db, accountId);
  if (rules.dailyTemplateCap === null) return;
  const today = zonedDayKey(now, rules.timeZone);
  const { count, error } = await db
    .from('messages')
    .select('id, conversations!inner(account_id)', {
      count: 'exact',
      head: true,
    })
    .eq('conversations.account_id', accountId)
    .eq('sender_type', 'bot')
    .eq('content_type', 'template')
    .gte('created_at', zonedDayStart(today, rules.timeZone).toISOString());
  if (error) throw error;
  if ((count ?? 0) < rules.dailyTemplateCap) return;
  await notifyDailyLimit(db, accountId, today);
  throw new NotYetError(
    getT('LibErrors')('send.dailyLimit'),
    nextDayOpening(rules, now)
  );
}
