import { describe, expect, it } from 'vitest';
import { asRead, asTyped, typingMs, withoutSentences } from './messages';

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

describe('asTyped', () => {
  it.each([
    ['dipende: te lo dice Giulia', 'dipende, te lo dice Giulia'],
    [
      'qualche ora basta; la partita iva serve',
      'qualche ora basta, la partita iva serve',
    ],
    ['a domani alle 12:30.', 'a domani alle 12:30'],
    ['perfetto!! allora a domani', 'perfetto, allora a domani'],
    ['è gratis — dura mezz’ora', 'è gratis, dura mezz’ora'],
    ['scrivo per Acme. ti va domani?', 'scrivo per Acme\nti va domani?'],
    ['alle 16. A domani.', 'alle 16\nA domani'],
    ['davvero?! dimmi', 'davvero? dimmi'],
    ['fatto! 👍', 'fatto 👍'],
    ['eccolo:\nhttps://acme.it/lavori.', 'eccolo\nhttps://acme.it/lavori'],
    ['guarda qui: https://acme.it/lavori', 'guarda qui https://acme.it/lavori'],
    ['scrivi a: info@acme.it', 'scrivi a info@acme.it'],
  ])('writes «%s» as a person would', (written, typed) => {
    expect(asTyped(written)).toBe(typed);
  });

  it.each([
    'ci penso...',
    'volentieri :)',
    'https://acme.it/a:b?c=1!2',
    'dalle 9:00 alle 12:30',
    'foto, testi ecc. li facciamo noi',
    'la Rossi S.r.l. che fattura 1.200 euro',
    '1. scegli il percorso',
    'il sig. Rossi, dalle 9–12',
  ])('leaves «%s» as it is', (text) => {
    expect(asTyped(text)).toBe(text);
  });
});
