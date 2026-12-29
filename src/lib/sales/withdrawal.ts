import { zonedDayKey } from '@/lib/ai/usage-days';
import { getT } from '@/lib/i18n/translate';
import { addDays, longDay, longMoment, type Day } from './days';
import type { Offer } from './offers';

// Whoever signs online as a private person may withdraw from the contract:
// in the EU for at least 14 days, on the same page, without giving a reason
// (articles 9 to 14 of Directive 2011/83/EU, 11a for the button).

/** Within how many days of hearing about it they are to be refunded. */
const REFUND_DAYS = 14;

/** National holidays in Italy, as month and day. */
const HOLIDAYS = [
  '01-01',
  '01-06',
  '04-25',
  '05-01',
  '06-02',
  '08-15',
  '10-04',
  '11-01',
  '12-08',
  '12-25',
  '12-26',
];

/** Right until 2099 (Carter's algorithm). */
function easterMonday(year: number): Day {
  let days = 225 - 11 * (year % 19);
  while (days > 50) days -= 30;
  if (days > 48) days -= 1;
  const weekday = (year + Math.floor(year / 4) + days + 1) % 7;
  return addDays(`${year}-03-01`, days + 7 - weekday);
}

function isWorkingDay(day: Day): boolean {
  const weekday = new Date(day).getUTCDay();
  return (
    weekday !== 0 &&
    weekday !== 6 &&
    !HOLIDAYS.includes(day.slice(5)) &&
    day !== easterMonday(Number(day.slice(0, 4)))
  );
}

/**
 * The last day to withdraw, or null when there is none. The day they sign
 * does not count, and one that falls on a holiday moves to the next working
 * day. Where the holidays are others, a day more does no harm.
 */
export function lastWithdrawalDay(signedOn: Day, days: number): Day | null {
  if (days === 0) return null;
  let day = addDays(signedOn, days);
  while (!isWorkingDay(day)) day = addDays(day, 1);
  return day;
}

/** By when to give back what they have paid. */
export function refundDay(cancelledAt: string, timeZone: string): Day {
  return addDays(zonedDayKey(cancelledAt, timeZone), REFUND_DAYS);
}

/** What they tell us by confirming: who they are, and from what. */
export function withdrawalStatement(
  offer: Pick<Offer, 'number' | 'package'>,
  name: string,
  signedOn: Day
): string {
  return getT('Contract')('withdrawal', {
    name,
    number: offer.number,
    package: offer.package.name,
    day: longDay(signedOn),
  });
}

/** The receipt they are owed: the same words, and when they reached us. */
export function withdrawalReceipt(
  offer: Pick<Offer, 'cancelled_at' | 'cancellation'>,
  timeZone: string
): string {
  return getT('Contract')('withdrawalReceipt', {
    statement: offer.cancellation!.statement,
    at: longMoment(new Date(offer.cancelled_at!), timeZone),
  });
}
