import { isDay, type Day } from './days';

// Reading what a form sends. Whatever is refused is refused with a key of
// `Api.sales`, for whoever is filling it in.

export class InputError extends Error {
  constructor(
    readonly key: string,
    readonly values?: Record<string, string | number>,
    /** 409 when it was fine until something changed. */
    readonly status: 400 | 404 | 409 = 400
  ) {
    super(key);
    this.name = 'InputError';
  }
}

type Fields = Record<string, unknown>;

export function asFields(value: unknown): Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : {};
}

export function readText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** One entry a line; the empty ones are left out. */
export function readLines(
  value: unknown,
  { most, max }: { most: number; max: number }
): string[] {
  const lines = Array.isArray(value) ? value : [];
  return lines
    .map((line) => readText(line, max))
    .filter(Boolean)
    .slice(0, most);
}

/** A whole number in the range, or `key` as the problem. */
export function readInteger(
  value: unknown,
  { min, max, key }: { min: number; max: number; key: string }
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new InputError(key, { min, max });
  }
  return value;
}

/** A link people can open, or null when there is none. */
export function readLink(value: unknown, key: string): string | null {
  const raw = readText(value, 1000);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    // Not a link at all.
  }
  throw new InputError(key);
}

export function readDay(value: unknown, key: string): Day {
  if (isDay(value)) return value;
  throw new InputError(key);
}

/** The day something happened: today at the latest. */
export function readPastDay(value: unknown, today: Day): Day {
  const day = readDay(value, 'day');
  if (day > today) throw new InputError('dayInFuture');
  return day;
}

/** A moment in time, or null when there is none. */
export function readInstant(value: unknown): string | null {
  if (value === null || value === '') return null;
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) throw new InputError('day');
  return new Date(at).toISOString();
}
