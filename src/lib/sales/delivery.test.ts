import { describe, expect, it } from 'vitest';
import type { Client } from './clients';
import { clientStage, deliveryClock, supportPeriod } from './delivery';
import { aClient, aPackage, held } from './testing/samples';

const ACCESSES = { Shopify: '2026-12-02', Domain: '2026-12-04' };
const START = [held(1, '2026-12-03')];
const NO_DELIVERY = aPackage({ delivery_days: null });

describe('deliveryClock', () => {
  const clock = (
    over: Partial<Client>,
    records = START,
    today = '2026-12-10'
  ) => deliveryClock(aClient(over), records, today);

  it('waits for the first call and for every access', () => {
    expect(clock({}, [])).toEqual({
      state: 'waiting',
      call: true,
      accesses: ['Shopify', 'Domain'],
    });
    expect(clock({ accesses: { Shopify: '2026-12-02' } })).toEqual({
      state: 'waiting',
      call: false,
      accesses: ['Domain'],
    });
    // Everything is here, but we have not talked yet.
    expect(clock({ accesses: ACCESSES }, [])).toMatchObject({ call: true });
    const missed = { ...START[0], status: 'missed' as const };
    expect(clock({ accesses: ACCESSES }, [missed])).toMatchObject({
      call: true,
    });
  });

  it('starts with the call when the accesses came before', () => {
    const accesses = { Shopify: '2026-12-02', Domain: '2026-12-02' };
    expect(clock({ accesses })).toEqual({
      state: 'running',
      from: '2026-12-03',
      due: '2026-12-13',
      left: 3,
    });
  });

  it('starts with the last access when it came after the call', () => {
    expect(clock({ accesses: ACCESSES })).toMatchObject({
      from: '2026-12-04',
      due: '2026-12-14',
    });
  });

  it('gives back the days the client made us lose', () => {
    expect(clock({ accesses: ACCESSES, delay_days: 3 })).toMatchObject({
      due: '2026-12-17',
      left: 7,
    });
  });

  it('is late from the day after the last one', () => {
    const on = (today: string) => clock({ accesses: ACCESSES }, START, today);
    expect(on('2026-12-14')).toMatchObject({ state: 'running', left: 0 });
    expect(on('2026-12-15')).toMatchObject({ state: 'late', late: 1 });
  });

  it('remembers when it was due, once delivered', () => {
    const delivered_on = '2026-12-12';
    expect(clock({ accesses: ACCESSES, delivered_on })).toEqual({
      state: 'delivered',
      on: delivered_on,
      due: '2026-12-14',
    });
    // Delivered without waiting for all of it.
    expect(clock({ delivered_on })).toMatchObject({ due: null });
  });

  it('counts from the payment when no call starts it all', () => {
    const sold = aPackage({ calls: [], accesses: [] });
    expect(clock({ package: sold }, [])).toMatchObject({ from: '2026-12-01' });
  });

  it('has nothing to say when nothing is delivered', () => {
    expect(clock({ package: NO_DELIVERY })).toEqual({ state: 'none' });
  });
});

describe('supportPeriod', () => {
  const support = (over: Partial<Client>, records = START) =>
    supportPeriod(aClient(over), records, '2026-12-29');

  it('starts with the delivery', () => {
    expect(support({})).toBeNull();
    expect(support({ delivered_on: '2026-12-12' })).toEqual({
      from: '2026-12-12',
      until: '2027-03-12',
      left: 73,
    });
  });

  it('starts with the first call when nothing is delivered', () => {
    expect(support({ package: NO_DELIVERY }, [])).toBeNull();
    expect(support({ package: NO_DELIVERY })).toMatchObject({
      from: '2026-12-03',
    });
  });

  it('is not in every package', () => {
    const sold = aPackage({ support_days: null });
    expect(support({ package: sold, delivered_on: '2026-12-12' })).toBeNull();
  });
});

describe('clientStage', () => {
  const stage = (
    over: Partial<Client>,
    records = START,
    today = '2026-12-10'
  ) => {
    const client = aClient(over);
    const clock = deliveryClock(client, records, today);
    return clientStage(client, clock, supportPeriod(client, records, today));
  };
  const delivered = { accesses: ACCESSES, delivered_on: '2026-12-08' };
  const noSupport = aPackage({ support_days: null });

  it('goes from the payment to the end of the support', () => {
    expect(stage({}, [])).toBe('onboarding');
    expect(stage({ accesses: ACCESSES })).toBe('building');
    expect(stage({ accesses: ACCESSES }, START, '2027-02-01')).toBe('building');
    expect(stage(delivered)).toBe('support');
    // The last day is still by their side.
    expect(stage(delivered, START, '2027-03-08')).toBe('support');
    expect(stage(delivered, START, '2027-03-09')).toBe('ended');
  });

  it('follows packages that have only one of the two', () => {
    expect(stage({ package: NO_DELIVERY }, [])).toBe('onboarding');
    expect(stage({ package: NO_DELIVERY })).toBe('support');
    expect(stage({ ...delivered, package: noSupport })).toBe('ended');
    const calls = aPackage({ delivery_days: null, support_days: null });
    expect(stage({ package: calls })).toBe('support');
  });

  it('stops when the client does', () => {
    expect(stage({ ...delivered, status: 'paused' })).toBe('paused');
    expect(stage({ status: 'refunded' }, [])).toBe('refunded');
  });
});
