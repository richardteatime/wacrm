import type { CallRecord, Client } from './clients';
import { addDays, daysBetween, latest, type Day } from './days';

// The days to deliver what was sold. They start with the first call when
// the client has already handed over every access, otherwise on the day the
// last one comes. A delay of the client moves the deadline by as many days.

export type DeliveryClock =
  /** Nothing to deliver. */
  | { state: 'none' }
  | { state: 'waiting'; call: boolean; accesses: string[] }
  | { state: 'running'; from: Day; due: Day; left: number }
  | { state: 'late'; from: Day; due: Day; late: number }
  | { state: 'delivered'; on: Day; due: Day | null };

type Delivery = Pick<
  Client,
  'package' | 'started_on' | 'accesses' | 'delay_days' | 'delivered_on'
>;

/** The day of the first call. A package without one starts when it is paid. */
export function firstCallDay(
  client: Pick<Client, 'package' | 'started_on'>,
  records: CallRecord[]
): Day | null {
  const first = client.package.calls.findIndex((c) => c.anchor === 'start');
  if (first < 0) return client.started_on;
  const record = records.find(({ number }) => number === first + 1);
  return record?.status === 'held' ? record.closed_on : null;
}

export function missingAccesses(
  client: Pick<Client, 'package' | 'accesses'>
): string[] {
  return client.package.accesses.filter((access) => !client.accesses[access]);
}

export function deliveryClock(
  client: Delivery,
  records: CallRecord[],
  today: Day
): DeliveryClock {
  const { accesses, delivery_days: days } = client.package;
  if (days === null) return { state: 'none' };

  const call = firstCallDay(client, records);
  const missing = missingAccesses(client);
  const from =
    call && missing.length === 0
      ? latest(call, ...accesses.map((access) => client.accesses[access]))
      : null;
  const due = from && addDays(from, days + client.delay_days);

  if (client.delivered_on) {
    return { state: 'delivered', on: client.delivered_on, due };
  }
  if (!from || !due) {
    return { state: 'waiting', call: !call, accesses: missing };
  }
  const left = daysBetween(today, due);
  return left >= 0
    ? { state: 'running', from, due, left }
    : { state: 'late', from, due, late: -left };
}

/** The days by the client's side, from the delivery on. */
export interface Support {
  from: Day;
  until: Day;
  /** 0 on the last day, negative afterwards. */
  left: number;
}

/** Null until they start, and for a package that has none. */
export function supportPeriod(
  client: Pick<Client, 'package' | 'started_on' | 'delivered_on'>,
  records: CallRecord[],
  today: Day
): Support | null {
  const { delivery_days, support_days } = client.package;
  if (support_days === null) return null;
  const from =
    delivery_days === null
      ? firstCallDay(client, records)
      : client.delivered_on;
  if (!from) return null;
  const until = addDays(from, support_days);
  return { from, until, left: daysBetween(today, until) };
}

export type ClientStage =
  | 'onboarding'
  | 'building'
  | 'support'
  | 'ended'
  | 'paused'
  | 'cancelled'
  | 'refunded';

export function clientStage(
  client: Pick<Client, 'package' | 'started_on' | 'delivered_on' | 'status'>,
  clock: DeliveryClock,
  support: Support | null
): ClientStage {
  if (client.status !== 'active') return client.status;
  if (clock.state === 'waiting') return 'onboarding';
  if (clock.state === 'running' || clock.state === 'late') return 'building';
  if (support) return support.left < 0 ? 'ended' : 'support';
  // Support that has not started waits for the first call.
  if (client.package.support_days !== null) return 'onboarding';
  return clock.state === 'delivered' ? 'ended' : 'support';
}
