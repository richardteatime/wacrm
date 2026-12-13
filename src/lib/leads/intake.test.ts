import { describe, expect, it } from 'vitest';

import { checkIntakeSecret, normalizeLeadPhone } from './intake';

describe('normalizeLeadPhone (Italy default)', () => {
  it.each([
    ['333 123 4567', '393331234567'],
    ['3931234567', '393931234567'],
    ['+39 333 123 4567', '393331234567'],
    ['0039 333-123-4567', '393331234567'],
    ['393331234567', '393331234567'],
    ['06 1234 5678', '390612345678'],
    ['+44 20 7946 0958', '442079460958'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeLeadPhone(raw)).toBe(expected);
  });

  it.each(['', '12ab', '12345', '555 1234', '+0 123'])('rejects %j', (raw) => {
    expect(normalizeLeadPhone(raw)).toBeNull();
  });
});

describe('checkIntakeSecret', () => {
  it('matches only the exact configured secret', () => {
    expect(checkIntakeSecret('abc', 'abc')).toBe(true);
    expect(checkIntakeSecret('abd', 'abc')).toBe(false);
    expect(checkIntakeSecret(null, 'abc')).toBe(false);
    expect(checkIntakeSecret('', '')).toBe(false);
  });
});
