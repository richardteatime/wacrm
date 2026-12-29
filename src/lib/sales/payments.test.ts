import { describe, expect, it } from 'vitest';
import {
  INSTALLMENT_CHOICES,
  planPayments,
  splitPrice,
  summarizePayments,
} from './payments';
import { TODAY } from './testing/samples';

describe('splitPrice', () => {
  it('keeps to whole amounts, and leaves the rest to the last one', () => {
    expect(splitPrice(400_000, 3)).toEqual([133_300, 133_300, 133_400]);
    expect(splitPrice(150_050, 2)).toEqual([75_000, 75_050]);
    expect(splitPrice(250_000, 1)).toEqual([250_000]);
  });

  it('never loses a cent', () => {
    for (const cents of [1, 99, 100, 99_999, 400_001]) {
      for (const count of INSTALLMENT_CHOICES) {
        const parts = splitPrice(cents, count);
        expect(parts).toHaveLength(count);
        expect(parts.reduce((sum, part) => sum + part)).toBe(cents);
      }
    }
  });
});

it('plans one instalment a month, from the first day on', () => {
  expect(planPayments(300_000, 3, '2026-12-29')).toEqual([
    { number: 1, amount_cents: 100_000, due_on: '2026-12-29' },
    { number: 2, amount_cents: 100_000, due_on: '2027-01-28' },
    { number: 3, amount_cents: 100_000, due_on: '2027-02-27' },
  ]);
});

describe('summarizePayments', () => {
  const [first, second, third] = planPayments(300_000, 3, '2026-11-29');

  it('is late from the day after', () => {
    const paid = { ...first, paid_on: '2026-11-29' };
    const open = [second, third].map((one) => ({ ...one, paid_on: null }));
    const payments = [paid, ...open];
    // Due today.
    expect(second.due_on).toBe(TODAY);
    expect(summarizePayments(payments, TODAY)).toMatchObject({
      paid: 1,
      total: 3,
      next: { number: 2 },
      late: [],
    });
    const { late } = summarizePayments(payments, '2026-12-30');
    expect(late.map(({ number }) => number)).toEqual([2]);
  });

  it('asks first for the one that was due first, whatever its number', () => {
    const payments = [
      { ...second, due_on: '2027-03-01', paid_on: null },
      { ...third, due_on: '2027-02-01', paid_on: null },
    ];
    expect(summarizePayments(payments, TODAY).next?.number).toBe(3);
    const all = [{ ...first, paid_on: TODAY }];
    expect(summarizePayments(all, TODAY)).toMatchObject({
      paid: 1,
      next: null,
    });
  });
});
