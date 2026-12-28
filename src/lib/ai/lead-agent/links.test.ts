import { describe, expect, it } from 'vitest';
import { findUnknownLinks, withoutUnknownLinks } from './links';

const KB = [
  'Lavori: https://www.acme.it/lavori/ e il video https://youtu.be/abc123?t=5',
  'Scrivi a info@acme.it',
];

describe('findUnknownLinks', () => {
  it.each([
    ['the same page', 'Guarda https://www.acme.it/lavori/'],
    ['the same page written differently', 'Guarda acme.it/lavori.'],
    [
      'a link in bold or in brackets',
      'Ecco *https://acme.it/lavori* (acme.it/lavori)',
    ],
    ['the site of a known page', 'Siamo su www.acme.it'],
    ['an address the business gave', 'Scrivi a INFO@acme.it!'],
    ['no link at all', 'Costa 1.500 euro, ci vediamo alle 10.30'],
    [
      'words that only look like a domain',
      'certo.io penso di sì, ok.ai prossimi passi',
    ],
    [
      'abbreviations and names with a slash',
      'Mi servono P.IVA/CF. Usiamo Next.js/React, chieda alla dott.ssa/dott. Riva',
    ],
  ])('accepts %s', (_name, reply) => {
    expect(findUnknownLinks(reply, KB)).toEqual([]);
  });

  it.each([
    ['[https://cal.com/acme/30min](https://cal.com/acme/30min)'],
    ['[www.cal.com/acme/30min](https://cal.com/acme/30min)'],
    ['[Prenota](https://cal.com/acme/30min)'],
    ['«https://cal.com/acme/30min»'],
    ['“https://cal.com/acme/30min”'],
    ['|https://cal.com/acme/30min|'],
    ['https://cal.com/acme/30min…'],
  ])('knows the link the business wrote as %s', (written) => {
    expect(
      findUnknownLinks('Eccolo: https://cal.com/acme/30min', [written])
    ).toEqual([]);
  });

  it.each([
    [
      'an invented page on a known site',
      'Vedi https://acme.it/prezzi',
      'acme.it/prezzi',
    ],
    ['another site', 'Vedi www.altro.com', 'altro.com'],
    ['a bare domain', 'Vedi altro.com', 'altro.com'],
    ['a video with another id', 'https://youtu.be/xyz', 'youtu.be/xyz'],
    ['an invented address', 'Scrivi a vendite@acme.it', 'vendite@acme.it'],
    ['a short link on an unusual domain', 'bit.ly/offerta', 'bit.ly/offerta'],
  ])('reports %s', (_name, reply, link) => {
    expect(findUnknownLinks(reply, KB)).toEqual([link]);
  });

  it('does not take a lookalike host for the real one', () => {
    expect(
      findUnknownLinks('https://acme.it.truffa.com/lavori', KB)
    ).toHaveLength(1);
    expect(
      findUnknownLinks('https://acme.it@truffa.com/lavori', KB)
    ).toHaveLength(1);
  });
});

describe('withoutUnknownLinks', () => {
  it('drops only the sentences that carry one', () => {
    const reply =
      'Certo! Qui trovi i prezzi: https://acme.it/prezzi. I lavori sono su acme.it/lavori. Che sito ti serve?';
    expect(withoutUnknownLinks(reply, KB)).toBe(
      'Certo! I lavori sono su acme.it/lavori. Che sito ti serve?'
    );
  });

  it('leaves nothing when that was the whole message', () => {
    expect(withoutUnknownLinks('Eccolo: altro.com', KB)).toBe('');
  });
});
