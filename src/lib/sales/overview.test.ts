import { describe, expect, it } from 'vitest';
import type { Client } from './clients';
import { clientOverview, isOngoing, urgency } from './overview';
import { planPayments } from './payments';
import { aClient, held, TODAY } from './testing/samples';

const ACCESSES = { Shopify: '2026-12-02', Domain: '2026-12-04' };

function overview(over: Partial<Client> = {}, bookings: string[] = []) {
  const payments = planPayments(300_000, 2, '2026-11-20').map((one, i) => ({
    ...one,
    paid_on: i === 0 ? '2026-11-20' : null,
  }));
  const calls = [held(1, '2026-12-03')];
  return clientOverview({ ...aClient(over), calls, payments }, bookings, TODAY);
}

it('puts together everything there is to say about a client', () => {
  const booking = '2027-01-07T09:00:00.000Z';
  const over = { accesses: ACCESSES, delivered_on: '2026-12-12' };
  expect(overview(over, [booking])).toMatchObject({
    clock: { state: 'delivered', due: '2026-12-14' },
    support: { until: '2027-03-12' },
    stage: 'support',
    next: { number: 2, starts_at: booking, is_booked: true },
    money: { paid: 1, total: 2, late: [{ number: 2 }] },
  });
});

it('has no next call for whoever is out', () => {
  expect(overview().next).toMatchObject({ number: 2 });
  expect(overview({ status: 'cancelled' }).next).toBeNull();
  expect(overview({ status: 'refunded' }).next).toBeNull();
});

describe('who comes first', () => {
  const order = (clients: Partial<Client>[]) =>
    clients
      .map((over) => {
        const client = aClient(over);
        const all = overview(over);
        return { name: client.name, key: urgency(client, all), ...all };
      })
      .sort((a, b) => a.key.localeCompare(b.key));

  it('is who waits for a refund, then for a delivery, the nearest first', () => {
    const sorted = order([
      { name: 'refunded', status: 'refunded' },
      { name: 'withdrew', status: 'cancelled' },
      { name: 'followed', delivered_on: '2026-12-12' },
      { name: 'just paid', started_on: '2026-12-28' },
      { name: 'paused', status: 'paused' },
      { name: 'finished', delivered_on: '2026-09-01' },
      { name: 'in time', accesses: ACCESSES, delay_days: 30 },
      { name: 'paid before', started_on: '2026-12-20' },
      { name: 'late', accesses: ACCESSES },
    ]);
    expect(sorted.map(({ name }) => name)).toEqual([
      'withdrew',
      'late',
      'in time',
      'paid before',
      'just paid',
      'followed',
      'paused',
      'finished',
      'refunded',
    ]);
    const ongoing = sorted.filter(({ stage }) => isOngoing(stage));
    expect(ongoing.map(({ name }) => name).at(-1)).toBe('followed');
  });
});
