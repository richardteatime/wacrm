import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  isDay,
  latest,
  longDay,
  longMoment,
  shortDay,
} from './days';

describe('days', () => {
  it('are days that exist, written in one way only', () => {
    expect(isDay('2028-02-29')).toBe(true);
    const others = ['2026-02-29', '2026-13-01', '29/12/2026', '', null, 20];
    for (const other of others) expect(isDay(other)).toBe(false);
  });

  it('are counted on the calendar, also when the clocks change', () => {
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2026-12-29', 7)).toBe('2027-01-05');
    expect(addDays('2027-01-05', -7)).toBe('2026-12-29');
    expect(daysBetween('2026-10-24', '2026-10-26')).toBe(2);
    expect(daysBetween('2027-01-05', '2026-12-29')).toBe(-7);
  });

  it('are written out for people', () => {
    expect(longDay('2026-12-29')).toBe('December 29, 2026');
    expect(shortDay('2026-12-29')).toBe('Tue, Dec 29, 2026');
    const at = new Date('2026-12-29T23:05:09.000Z');
    expect(longMoment(at, 'Europe/Rome')).toMatch(
      /^December 30, 2026 at 12:05:09.AM GMT\+1$/
    );
  });

  it('have a latest one', () => {
    expect(latest('2026-12-29', '2027-01-02', '2026-12-31')).toBe('2027-01-02');
  });
});
