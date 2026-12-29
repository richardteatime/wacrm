import { describe, expect, it } from 'vitest';
import { asRead, typingMs, withoutSentences } from './messages';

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

describe('withoutSentences', () => {
  const without = (message: string) =>
    withoutSentences(message, (sentence) => sentence.includes('990'));

  it('drops only the ones that are unfit', () => {
    expect(
      without('Certo! Un sito costa 990 €. Ne hai già uno?\nDimmi pure.')
    ).toBe('Certo! Ne hai già uno? Dimmi pure.');
  });

  it('does not take the full stop of a link for the end of one', () => {
    const message = 'I lavori sono su acme.it/lavori. Che sito ti serve?';
    expect(without(message)).toBe(message);
  });

  it('leaves nothing when that was the whole message', () => {
    expect(without('Costa 990 €')).toBe('');
  });
});
