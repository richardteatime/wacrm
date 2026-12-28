import { describe, expect, it } from 'vitest';
import { asRead, typingMs } from './messages';

const ms = (text: string) => typingMs({ text });

describe('typingMs', () => {
  it('takes longer for a longer message, within reason', () => {
    expect(ms('ok')).toBeGreaterThanOrEqual(1000);
    expect(ms('ok')).toBeLessThan(ms('e hai già un sito, o parti da zero?'));
    expect(ms('a'.repeat(4000))).toBeLessThanOrEqual(6000);
  });

  it('does not type links and files: they are ready', () => {
    const media = { kind: 'document', url: '/x.pdf' } as const;
    expect(ms(`https://acme.it/${'a'.repeat(200)}`)).toBe(ms(''));
    expect(typingMs({ text: 'Listino 2027', media })).toBe(ms(''));
  });
});

describe('asRead', () => {
  it('tells a file from the words', () => {
    const media = { kind: 'image', url: '/x.png' } as const;
    expect(asRead({ text: 'Il negozio' })).toBe('Il negozio');
    expect(asRead({ text: 'Il negozio', media })).toBe('[immagine] Il negozio');
  });
});
