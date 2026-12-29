import { describe, expect, it } from 'vitest';
import {
  asFields,
  InputError,
  readDay,
  readInstant,
  readInteger,
  readLines,
  readLink,
  readPastDay,
  readText,
} from './input';
import { TODAY } from './testing/samples';

/** The key it is refused with, or undefined when it is not. */
function refusal(read: () => unknown): string | undefined {
  try {
    read();
  } catch (err) {
    if (err instanceof InputError) return err.key;
    throw err;
  }
}

describe('reading what a form sends', () => {
  it('takes anything that is not an object for an empty one', () => {
    for (const body of [null, undefined, 'text', 3, ['a']]) {
      expect(asFields(body)).toEqual({});
    }
  });

  it('trims and cuts texts', () => {
    expect(readText('  hello  ', 4)).toBe('hell');
    expect(readText(12, 4)).toBe('');
    const lines = [' a ', '', 'b', null, 'c'];
    expect(readLines(lines, { most: 2, max: 10 })).toEqual(['a', 'b']);
    expect(readLines('a', { most: 2, max: 10 })).toEqual([]);
  });

  it('takes whole numbers in their range', () => {
    const range = { min: 0, max: 10, key: 'price' };
    expect(readInteger(0, range)).toBe(0);
    expect(readInteger(10, range)).toBe(10);
    for (const other of [-1, 11, 1.5, NaN, '5', null]) {
      expect(refusal(() => readInteger(other, range))).toBe('price');
    }
  });

  it('takes links that open in a browser', () => {
    expect(readLink(' https://pay.test ', 'link')).toBe('https://pay.test/');
    expect(readLink('', 'link')).toBeNull();
    for (const other of ['pay.test', 'javascript:alert(1)', 'mailto:a@b.c']) {
      expect(refusal(() => readLink(other, 'link'))).toBe('link');
    }
  });

  it('takes days, and for what has happened none after today', () => {
    expect(readDay('2027-02-01', 'day')).toBe('2027-02-01');
    expect(refusal(() => readDay('tomorrow', 'validUntil'))).toBe('validUntil');
    expect(readPastDay(TODAY, TODAY)).toBe(TODAY);
    expect(refusal(() => readPastDay('2026-12-30', TODAY))).toBe('dayInFuture');
  });

  it('takes moments in time, or none', () => {
    const at = '2026-12-29T10:00:00.000Z';
    expect(readInstant('2026-12-29T11:00:00+01:00')).toBe(at);
    expect(readInstant(null)).toBeNull();
    expect(readInstant('')).toBeNull();
    expect(refusal(() => readInstant('at ten'))).toBe('day');
    expect(refusal(() => readInstant(5))).toBe('day');
  });
});
