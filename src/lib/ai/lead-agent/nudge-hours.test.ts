import { describe, expect, it } from 'vitest';
import { parseNudgeHours } from './nudge-hours';
import { LeadSettingsError } from './settings-error';

describe('parseNudgeHours', () => {
  it.each([[[]], [[2]], [[3, 20]], [[20, 22]]])('takes %j', (hours) => {
    expect(parseNudgeHours(hours)).toEqual(hours);
  });

  it.each([
    ['too soon', [1], 'Message 1: the hours must be a whole number from 2'],
    ['too late for WhatsApp', [23], 'to 22'],
    ['one after the other', [3, 4], 'Message 2: .* from 5 to 22'],
    ['the other way round', [20, 3], 'Message 2'],
    ['an empty field', [null], 'Message 1'],
    ['half an hour', [2.5], 'Message 1'],
    ['a text', ['3'], 'Message 1'],
    ['too many', [2, 5, 8], 'at most 2'],
    ['no list', 3, 'at most 2'],
  ])('refuses %s, and says why', (_name, raw, why) => {
    const parse = () => parseNudgeHours(raw);
    expect(parse).toThrow(LeadSettingsError);
    expect(parse).toThrow(new RegExp(why));
  });
});
