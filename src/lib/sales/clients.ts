import type { Day } from './days';
import type { PackageContent } from './packages';

export const CLIENT_STATUSES = ['active', 'paused', 'refunded'] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export interface Client {
  id: string;
  account_id: string;
  contact_id: string | null;
  offer_id: string;
  name: string;
  package: PackageContent;
  /** The day they paid. */
  started_on: Day;
  /** What they have handed over, and when: { "Shopify": "2026-12-29" }. */
  accesses: Record<string, Day>;
  /** Days they made us lose since. */
  delay_days: number;
  delivered_on: Day | null;
  delivery_url: string | null;
  launched_on: Day | null;
  status: ClientStatus;
  notes: string | null;
  alerts: string[];
  created_at: string;
}

export type CallStatus = 'open' | 'held' | 'missed';

/** What there is to say about one of the calls in the package. */
export interface CallRecord {
  number: number;
  starts_at: string | null;
  status: CallStatus;
  closed_on: Day | null;
  notes: string | null;
}
