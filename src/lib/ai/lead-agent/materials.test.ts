import { describe, expect, it } from 'vitest';
import {
  findMaterial,
  isAmong,
  parseMaterials,
  toMessage,
  type Material,
} from './materials';
import { LeadSettingsError } from './settings-error';

const ACCOUNT = '0a0a0a0a-0000-4000-8000-000000000001';
const OTHERS = '0b0b0b0b-0000-4000-8000-000000000002';
const file = (account: string) =>
  `/api/media/flow-media/account-${account}/1700000000000-listino.pdf`;

const SITES: Material = {
  kind: 'link',
  title: 'Siti per ristoranti',
  when: 'Quando dice che ha un ristorante',
  url: 'https://acme.it/ristoranti',
};
const PRICES: Material = {
  kind: 'document',
  title: 'Listino 2027',
  when: 'Quando chiede i prezzi',
  url: file(ACCOUNT),
};

describe('a material in the chat', () => {
  it('is known by its place in the list', () => {
    expect(findMaterial([SITES, PRICES], 'M2')).toBe(PRICES);
    expect(findMaterial([SITES, PRICES], 'M3')).toBeNull();
    expect(findMaterial([SITES, PRICES], null)).toBeNull();
  });

  it('is a bare link, or a file under its name', () => {
    expect(toMessage(SITES)).toEqual({ text: 'https://acme.it/ristoranti' });
    expect(toMessage(PRICES)).toEqual({
      text: 'Listino 2027',
      media: { kind: 'document', url: PRICES.url },
    });
  });

  it.each([
    [SITES, 'eccoli: www.acme.it/ristoranti/', true],
    [SITES, 'trovi tutto su acme.it', false],
    [PRICES, '[documento] Listino 2027', true],
    [PRICES, '[operatore umano] [documento] Listino 2027', true],
    [PRICES, 'il Listino 2027 te lo mando dopo', false],
  ])('knows if it was sent: %o in %j', (material, message, expected) => {
    expect(isAmong(material, ['ciao', message])).toBe(expected);
  });
});

describe('parseMaterials', () => {
  const parse = (...raw: unknown[]) => parseMaterials(raw, ACCOUNT);

  it('keeps what is used, tidied up', () => {
    expect(
      parse(
        {
          ...SITES,
          title: ' Siti per  ristoranti ',
          when: 'Quando dice che\nha un ristorante',
          surprise: true,
        },
        PRICES
      )
    ).toEqual([SITES, PRICES]);
  });

  it('completes a link typed without its scheme', () => {
    const [{ url }] = parse({ ...SITES, url: 'acme.it/ristoranti' });
    expect(url).toBe('https://acme.it/ristoranti');
  });

  it('may be emptied', () => {
    expect(parse()).toEqual([]);
  });

  it.each([
    ['too many', Array(16).fill(SITES), 'at most 15'],
    ['nothing in particular', [null], 'Material 1'],
    ['no name', [SITES, { ...PRICES, title: ' ' }], 'Material 2'],
    ['a name that is a speech', [{ ...SITES, title: 'a'.repeat(61) }], '60'],
    [
      'the same name twice',
      [SITES, { ...PRICES, title: 'SITI per ristoranti' }],
      'already',
    ],
    ['no idea of when', [{ ...SITES, when: '' }], 'when'],
    ['a link that goes nowhere', [{ ...SITES, url: 'boh' }], 'not valid'],
    ['a link with a space', [{ ...SITES, url: 'acme.it/a b' }], 'not valid'],
    [
      'a link that is code',
      [{ ...SITES, url: 'javascript:alert(1)//a.it' }],
      'not valid',
    ],
    ['a file as a link', [{ ...SITES, url: PRICES.url }], 'not valid'],
    ['a file of others', [{ ...PRICES, url: file(OTHERS) }], 'upload'],
    ['a file kept elsewhere', [{ ...PRICES, url: SITES.url }], 'upload'],
    ['a kind it cannot send', [{ ...PRICES, kind: 'audio' }], 'upload'],
  ])('refuses %s', (_name, raw, message) => {
    const run = () => parseMaterials(raw, ACCOUNT);
    expect(run).toThrow(LeadSettingsError);
    expect(run).toThrow(message);
  });

  it('refuses what is not a list', () => {
    expect(() => parseMaterials('M1', ACCOUNT)).toThrow(LeadSettingsError);
  });
});
