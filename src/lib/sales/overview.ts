import { clientCalls, nextCall, type ClientCall } from './calls';
import { isOver, type CallRecord, type Client } from './clients';
import type { Day } from './days';
import {
  clientStage,
  deliveryClock,
  supportPeriod,
  type ClientStage,
  type DeliveryClock,
  type Support,
} from './delivery';
import {
  summarizePayments,
  type ClientPayment,
  type PaymentSummary,
} from './payments';

/** Everything the screens say about a client, as of today. */
export interface ClientOverview {
  clock: DeliveryClock;
  support: Support | null;
  stage: ClientStage;
  calls: ClientCall[];
  next: ClientCall | null;
  money: PaymentSummary;
}

export function clientOverview(
  client: Client & { calls: CallRecord[]; payments: ClientPayment[] },
  /** When the calls are that they have booked on the calendar. */
  bookings: string[],
  today: Day
): ClientOverview {
  const { calls: records, payments } = client;
  const clock = deliveryClock(client, records, today);
  const support = supportPeriod(client, records, today);
  const calls = clientCalls(client, records, bookings, clock, today);
  return {
    clock,
    support,
    stage: clientStage(client, clock, support),
    calls,
    next: isOver(client.status) ? null : nextCall(calls),
    money: summarizePayments(payments, today),
  };
}

/** Whoever needs us first comes first. */
const STAGE_ORDER: ClientStage[] = [
  // They may have to be refunded, and that by a certain day.
  'cancelled',
  'building',
  'onboarding',
  'support',
  'paused',
  'ended',
  'refunded',
];

/** The stages in which there is still something to do. */
export function isOngoing(stage: ClientStage): boolean {
  return STAGE_ORDER.indexOf(stage) < STAGE_ORDER.indexOf('paused');
}

/** To sort clients by, as text. */
export function urgency(
  client: Pick<Client, 'started_on'>,
  { stage, clock, support }: Pick<ClientOverview, 'stage' | 'clock' | 'support'>
): string {
  const day =
    clock.state === 'running' || clock.state === 'late'
      ? clock.due
      : (support?.until ?? client.started_on);
  return `${STAGE_ORDER.indexOf(stage)} ${day}`;
}
