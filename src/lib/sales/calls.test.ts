import { describe, expect, it } from 'vitest';
import { clientCalls, nextCall } from './calls';
import type { CallRecord, Client } from './clients';
import { deliveryClock } from './delivery';
import { aClient, aPackage, held } from './testing/samples';

const ACCESSES = { Shopify: '2026-12-02', Domain: '2026-12-04' };
const START = held(1, '2026-12-03');

function calls(
  over: Partial<Client> = {},
  records: CallRecord[] = [],
  { bookings = [] as string[], today = '2026-12-10' } = {}
) {
  const client = aClient(over);
  const clock = deliveryClock(client, records, today);
  return clientCalls(client, records, bookings, clock, today);
}
const days = (...args: Parameters<typeof calls>) =>
  calls(...args).map(({ due_on }) => due_on);

describe('the day of each call', () => {
  it('is a guess until what was sold is delivered', () => {
    const waiting = calls({}, [], { today: '2026-12-01' });
    // Two days to the first call, three for the accesses, ten to deliver.
    expect(waiting.map(({ due_on }) => due_on)).toEqual([
      '2026-12-03',
      '2026-12-16',
      '2026-12-23',
      '2026-12-30',
    ]);
    expect(waiting.map(({ is_estimate }) => is_estimate)).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  it('follows the deadline, then the delivery', () => {
    const running = { accesses: ACCESSES };
    expect(days(running, [START]).slice(1, 3)).toEqual([
      '2026-12-14',
      '2026-12-21',
    ]);
    const delivered = { accesses: ACCESSES, delivered_on: '2026-12-09' };
    const [, handover, numbers] = calls(delivered, [START]);
    expect(handover).toMatchObject({
      due_on: '2026-12-09',
      is_estimate: false,
    });
    expect(numbers).toMatchObject({ due_on: '2026-12-16', is_estimate: false });
  });

  it('never guesses a day that has passed', () => {
    const today = '2027-02-01';
    // Late, still without the accesses, or delivered long before the launch.
    expect(days({ accesses: ACCESSES }, [START], { today })[1]).toBe(today);
    expect(days({}, [], { today })[1]).toBe('2027-02-11');
    const delivered = { accesses: ACCESSES, delivered_on: '2026-12-09' };
    expect(days(delivered, [START], { today })[3]).toBe(today);
  });

  it('counts from the launch once there is one', () => {
    const over = { delivered_on: '2026-12-09', launched_on: '2026-12-10' };
    expect(calls(over, [START])[3]).toMatchObject({
      due_on: '2026-12-24',
      is_estimate: false,
    });
  });
});

describe('what has become of the calls', () => {
  it('is what people have noted down', () => {
    const missed: CallRecord = {
      number: 2,
      status: 'missed',
      closed_on: '2026-12-09',
      starts_at: null,
      notes: 'On holiday',
    };
    const list = calls({}, [START, missed]);
    expect(list.map(({ status }) => status)).toEqual([
      'held',
      'missed',
      'open',
      'open',
    ]);
    expect(list[1]).toMatchObject({ title: 'Handover', notes: 'On holiday' });
    expect(nextCall(list)?.number).toBe(3);
    expect(nextCall(list.slice(0, 2))).toBeNull();
  });

  it('gives the calls booked on the calendar to the first open ones', () => {
    const typed: CallRecord = {
      ...START,
      number: 2,
      status: 'open',
      closed_on: null,
      starts_at: '2026-12-14T09:00:00+00:00',
    };
    const bookings = [
      '2026-12-21T09:00:00.000Z',
      '2026-12-12T09:00:00.000Z',
      // The one somebody has typed in as well.
      '2026-12-14T09:00:00.000Z',
    ];
    const list = calls({}, [START, typed], { bookings });
    expect(
      list.map(({ starts_at, is_booked }) => [starts_at, is_booked])
    ).toEqual([
      [null, false],
      [typed.starts_at, false],
      [bookings[1], true],
      [bookings[0], true],
    ]);
  });

  it('is nothing in a package without any', () => {
    expect(calls({ package: aPackage({ calls: [] }) })).toEqual([]);
  });
});
