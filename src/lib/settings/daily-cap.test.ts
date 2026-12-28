import { expect, it } from 'vitest';
import { parseDailyCap } from './daily-cap';

it.each([
  ['', null],
  ['  ', null],
  ['1', 1],
  [' 250 ', 250],
  ['100000', 100_000],
  ['100001', undefined],
  ['0', undefined],
  ['-5', undefined],
  ['2.5', undefined],
  ['many', undefined],
])('reads %j as %s', (raw, cap) => {
  expect(parseDailyCap(raw)).toBe(cap);
});
