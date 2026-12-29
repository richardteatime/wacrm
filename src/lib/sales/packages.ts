import {
  asFields,
  InputError,
  readInteger,
  readLines,
  readText,
} from './input';

/** What the day of a call is counted from. */
export const CALL_ANCHORS = ['start', 'delivery', 'launch'] as const;
export type CallAnchor = (typeof CALL_ANCHORS)[number];

export interface PlannedCall {
  title: string;
  anchor: CallAnchor;
  days: number;
  /** What it is about, what the client does next, what they bring to it. */
  agenda: string;
  homework: string;
  bring: string;
}

/** What is sold. Offers and clients keep a copy of it as it was. */
export interface PackageContent {
  name: string;
  /** Who it is for. */
  audience: string;
  /** How long it all takes, as the contract says it. */
  duration: string;
  includes: string[];
  /** What people might take for granted, and is not in it. */
  excludes: string;
  /** What is delivered, such as "Shop online", and in how many days. */
  delivery: string;
  delivery_days: number | null;
  /** What we need from the client before those days start. */
  accesses: string[];
  /** Days by their side, once it is delivered. */
  support_days: number | null;
  calls: PlannedCall[];
}

export interface Package {
  id: string;
  content: PackageContent;
  price_cents: number;
  is_active: boolean;
  position: number;
}

export const MAX_CALLS = 60;
export const MAX_PRICE_CENTS = 1_000_000_000;

function readDays(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return readInteger(value, { min: 1, max: 730, key: 'days' });
}

function readCall(value: unknown): PlannedCall {
  const call = asFields(value);
  const title = readText(call.title, 120);
  if (!title) throw new InputError('callTitle');
  const anchor = CALL_ANCHORS.find((known) => known === call.anchor);
  return {
    title,
    anchor: anchor ?? 'delivery',
    days: readInteger(call.days, { min: 0, max: 730, key: 'callDays' }),
    agenda: readText(call.agenda, 1000),
    homework: readText(call.homework, 1000),
    bring: readText(call.bring, 1000),
  };
}

export function readPackage(
  body: unknown
): Pick<Package, 'content' | 'price_cents' | 'is_active'> {
  const fields = asFields(body);
  const content = asFields(fields.content);
  const name = readText(content.name, 120);
  if (!name) throw new InputError('packageName');
  const calls = Array.isArray(content.calls) ? content.calls : [];
  if (calls.length > MAX_CALLS) {
    throw new InputError('tooManyCalls', { max: MAX_CALLS });
  }
  return {
    content: {
      name,
      audience: readText(content.audience, 500),
      duration: readText(content.duration, 300),
      includes: readLines(content.includes, { most: 40, max: 600 }),
      excludes: readText(content.excludes, 600),
      delivery: readText(content.delivery, 60),
      delivery_days: readDays(content.delivery_days),
      accesses: readLines(content.accesses, { most: 20, max: 120 }),
      support_days: readDays(content.support_days),
      calls: calls.map(readCall),
    },
    price_cents: readInteger(fields.price_cents, {
      min: 0,
      max: MAX_PRICE_CENTS,
      key: 'price',
    }),
    is_active: fields.is_active !== false,
  };
}
