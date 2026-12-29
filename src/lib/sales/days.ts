import { APP_DATE_LOCALE, APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';

/** A day on the calendar, such as "2026-12-29". A deadline is not an instant. */
export type Day = string;

const DAY_MS = 86_400_000;

export function isDay(value: unknown): value is Day {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const at = Date.parse(value);
  // February 30th is read as March 2nd by some engines.
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value;
}

export function addDays(day: Day, days: number): Day {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Negative when `to` comes first. */
export function daysBetween(from: Day, to: Day): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export function latest(...days: Day[]): Day {
  return days.reduce((a, b) => (a > b ? a : b));
}

/** "29 December 2026" */
export function longDay(day: Day): string {
  return new Intl.DateTimeFormat(APP_FORMAT_LOCALE, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(day));
}

/** To the second, for what may have to be proved. */
export function longMoment(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat(APP_FORMAT_LOCALE, {
    dateStyle: 'long',
    timeStyle: 'long',
    timeZone,
  }).format(at);
}

/** "Tue, Dec 29, 2026", where there is little room. */
export function shortDay(day: Day): string {
  return new Intl.DateTimeFormat(APP_DATE_LOCALE, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(day));
}
