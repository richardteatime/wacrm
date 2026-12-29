import type { CallRecord, CallStatus, Client } from './clients';
import { addDays, latest, type Day } from './days';
import type { DeliveryClock } from './delivery';
import type { PlannedCall } from './packages';

/** A call of the client's package, with what has become of it. */
export interface ClientCall extends PlannedCall {
  number: number;
  status: CallStatus;
  closed_on: Day | null;
  notes: string | null;
  /** When it is, as typed in the CRM or booked on the calendar. */
  starts_at: string | null;
  is_booked: boolean;
  /** By when it should be held. */
  due_on: Day;
  /** The day it is counted from is still to come. */
  is_estimate: boolean;
}

/** What clients usually take to hand over the accesses. */
const ACCESS_DAYS = 3;
/** Until the launch, calls counted from it follow the one before. */
const NEXT_CALL_DAYS = 7;

/** When what was sold is delivered, or when it should be. */
function deliveryDay(
  client: Pick<Client, 'package' | 'started_on' | 'delay_days'>,
  clock: DeliveryClock,
  today: Day
): Day {
  if (clock.state === 'delivered') return clock.on;
  if (clock.state === 'running') return clock.due;
  if (clock.state === 'late') return today;
  const first = client.package.calls.find((call) => call.anchor === 'start');
  const start = addDays(client.started_on, first?.days ?? 0);
  if (clock.state === 'none') return start;
  const days = client.package.delivery_days ?? 0;
  return latest(
    addDays(start, ACCESS_DAYS + days + client.delay_days),
    addDays(today, days)
  );
}

/**
 * Every call in order. `bookings` are the calls the contact has booked on
 * the calendar since they became a client: each goes to the first open call
 * without a time of its own.
 */
export function clientCalls(
  client: Pick<Client, 'package' | 'started_on' | 'delay_days' | 'launched_on'>,
  records: CallRecord[],
  bookings: string[],
  clock: DeliveryClock,
  today: Day
): ClientCall[] {
  const delivery = deliveryDay(client, clock, today);
  const isDelivered = clock.state === 'delivered' || clock.state === 'none';
  const known = new Map(records.map((record) => [record.number, record]));
  const typed = new Set(
    records.flatMap(({ starts_at }) =>
      starts_at ? [Date.parse(starts_at)] : []
    )
  );
  const free = bookings
    .filter((start) => !typed.has(Date.parse(start)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));

  let previous = client.started_on;
  return client.package.calls.map((planned, i) => {
    const record = known.get(i + 1);
    const status = record?.status ?? 'open';
    const typedStart = record?.starts_at ?? null;
    const booked =
      status === 'open' && !typedStart ? (free.shift() ?? null) : null;

    const { anchor, days } = planned;
    let due: Day;
    let isEstimate = false;
    if (anchor === 'start') {
      due = addDays(client.started_on, days);
    } else if (anchor === 'delivery') {
      due = addDays(delivery, days);
      isEstimate = !isDelivered;
    } else if (client.launched_on) {
      due = addDays(client.launched_on, days);
    } else {
      due = latest(addDays(previous, NEXT_CALL_DAYS), today);
      isEstimate = true;
    }
    previous = due;

    return {
      ...planned,
      number: i + 1,
      status,
      closed_on: record?.closed_on ?? null,
      notes: record?.notes ?? null,
      starts_at: typedStart ?? booked,
      is_booked: booked !== null,
      due_on: due,
      is_estimate: isEstimate,
    };
  });
}

/** The first one still to be held. */
export function nextCall(calls: ClientCall[]): ClientCall | null {
  return calls.find((call) => call.status === 'open') ?? null;
}
