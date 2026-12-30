import { zonedDayKey } from '@/lib/ai/usage-days';
import { minutesInTimeZone } from '@/lib/automations/time-of-day';
import { appLocale } from '@/lib/i18n/translate';

// Which free times to offer, and how to say them.

const HOUR_MS = 3_600_000;
/** From now to the first offer, and between the two. */
const APART_MS = 2 * HOUR_MS;
/** When people with a job can talk: lunch break, then after work. */
const LUNCH = [12.5 * 60, 14.5 * 60] as const;
const EVENING = [18 * 60, 20 * 60] as const;

/**
 * The two times to offer first, earliest first: one around lunch and one in
 * the evening, or the next free ones. Empty when there are not two.
 */
export function pickTwo(
  openings: string[],
  now: Date,
  timeZone: string
): string[] {
  const free = openings.filter(
    (start) => Date.parse(start) - now.getTime() >= APART_MS
  );
  const firstIn = ([from, to]: readonly [number, number]) =>
    free.find((start) => {
      const minutes = minutesInTimeZone(new Date(start), timeZone);
      return minutes >= from && minutes < to;
    });
  const picked = [firstIn(LUNCH), firstIn(EVENING)].filter(
    (start) => start !== undefined
  );
  for (const start of free) {
    if (picked.length === 2) break;
    const isApart = picked.every(
      (other) => Math.abs(Date.parse(other) - Date.parse(start)) >= APART_MS
    );
    if (isApart) picked.push(start);
  }
  return picked.length === 2 ? picked.sort() : [];
}

const WORDS = {
  it: {
    today: 'oggi',
    tomorrow: 'domani',
    at: 'alle',
    or: 'oppure',
    noTimes: 'in pausa pranzo o verso sera',
  },
  en: {
    today: 'today',
    tomorrow: 'tomorrow',
    at: 'at',
    or: 'or',
    noTimes: 'at lunchtime or in the evening',
  },
  es: {
    today: 'hoy',
    tomorrow: 'mañana',
    at: 'a las',
    or: 'o',
    noTimes: 'a mediodía o por la tarde',
  },
  pt: {
    today: 'hoje',
    tomorrow: 'amanhã',
    at: 'às',
    or: 'ou',
    noTimes: 'na hora do almoço ou ao fim da tarde',
  },
} as const;
type Language = keyof typeof WORDS;

/** From a WhatsApp template language such as `it` or `pt_BR`. */
function languageOf(code: string): Language {
  const base = code.toLowerCase().split(/[-_]/)[0];
  return base in WORDS ? (base as Language) : 'en';
}

/** "2026-12-29 12:30", local. */
export function localStamp(start: string | Date, timeZone: string): string {
  const at = new Date(start);
  const minutes = minutesInTimeZone(at, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${zonedDayKey(at, timeZone)} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** Does a text name the time of this local stamp? "12:30", "12.30", "alle 9". */
export function namesTime(text: string, stamp: string): boolean {
  const [hour, minutes] = stamp.slice(11).split(':');
  const h = `0?${Number(hour)}`;
  const onTheHour =
    minutes === '00' ? `|\\balle (?:ore )?${h}(?![:.]?\\d)` : '';
  return new RegExp(
    `(?<!\\d[:.]?)${h}[:.]${minutes}(?!\\d)${onTheHour}`,
    'i'
  ).test(text);
}

/** "Tue, Dec 29, 12:30 PM", for the people who work in the CRM. */
export function callTime(start: string, timeZone: string): string {
  return new Date(start).toLocaleString(appLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
}

/** "oggi", "domani", or the day of the week: at most six days ahead. */
export function dayName(
  start: string,
  now: Date,
  timeZone: string,
  language = 'it'
): string {
  const known = languageOf(language);
  const words = WORDS[known];
  const day = zonedDayKey(start, timeZone);
  const today = zonedDayKey(now, timeZone);
  const daysAhead = (Date.parse(day) - Date.parse(today)) / (24 * HOUR_MS);
  if (daysAhead === 0) return words.today;
  if (daysAhead === 1) return words.tomorrow;
  const weekday = new Intl.DateTimeFormat(known, { weekday: 'long', timeZone });
  return (known === 'es' ? 'el ' : '') + weekday.format(new Date(start));
}

/** "oggi alle 18 oppure domani alle 12:30", or a question to answer. */
export function sayTwoTimes(
  openings: string[],
  now: Date,
  timeZone: string,
  language: string
): string {
  const known = languageOf(language);
  const words = WORDS[known];
  const two = pickTwo(openings, now, timeZone);
  if (two.length === 0) return words.noTimes;
  const [first, second] = two.map((start) => {
    const time = localStamp(start, timeZone).slice(11).replace(/^0/, '');
    return {
      day: dayName(start, now, timeZone, language),
      // "alle 18", as people say it. In English "at 18" is not a time.
      time: known === 'en' ? time : time.replace(/:00$/, ''),
    };
  });
  return [
    `${first.day} ${words.at} ${first.time}`,
    words.or,
    second.day === first.day ? '' : second.day,
    words.at,
    second.time,
  ]
    .filter(Boolean)
    .join(' ');
}
