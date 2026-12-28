import { describe, expect, it } from 'vitest';
import { typingMs } from './messages';

const ms = (text: string) => typingMs({ text });

describe('typingMs', () => {
  it('takes longer for a longer message, within reason', () => {
    expect(ms('ok')).toBeGreaterThanOrEqual(1000);
    expect(ms('ok')).toBeLessThan(ms('e hai già un sito, o parti da zero?'));
    expect(ms('a'.repeat(4000))).toBeLessThanOrEqual(6000);
  });

  it('does not type links: they are pasted', () => {
    expect(ms(`https://acme.it/${'a'.repeat(200)}`)).toBe(ms(''));
  });
});
