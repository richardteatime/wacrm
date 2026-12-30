import { describe, expect, it } from 'vitest';
import { findUnknownFigures } from './amounts';

const SOURCES = [
  'A blog: da 800 a 1.400 €. An app is 1490 + IVA.',
  'Sites from 1.500 €, shops from €2,900. Hosting 49 euro a month. Paid in one go: 10% off. Call us on 02 1234 5678.',
  '{"budget":"da_500_€_a_1.000_€"}',
  'My number is +39 333 1234567, my account IT60X0542811101000000123456',
];
const unknown = (reply: string) => findUnknownFigures(reply, SOURCES);

describe('findUnknownFigures', () => {
  it.each([
    'di solito si parte da 1500 euro',
    'si parte da 1.500€ + IVA',
    'from €1,500.00, then 49 € a month',
    'un negozio parte da 2,9k €',
    'mi scrivi tra i 500 € e i 1.000 €, giusto?',
    'pagando subito c’è uno sconto del 10%',
    'il numero è 02-12345678',
    'ti chiamiamo al 333 1234567?',
    'il conto è IT60 X054 2811 1010 0000 0123 456',
    'di solito si parte da 800 €, l’app viene 1.490 € + IVA',
    'il 40% di chi compra lascia un riscontro, o manda lo scontrino',
    'il primo mese è 0 €',
    'le call sono 3\n1 500 € per il sito, 49 € al mese',
    // Neither prices nor discounts.
    'store online in 7 giorni, poi 90 giorni insieme e 12 call',
    'il 100% online, ci sentiamo il 31/12/2026 alle 10:30',
    'nel 2026 ne abbiamo fatti 300, tra 10.000 e 20.000 visite',
  ])('lets through «%s»', (reply) => {
    expect(unknown(reply)).toEqual([]);
  });

  it.each([
    ['con 700 euro se ne può parlare', ['700 euro']],
    ['sì, 990 € tutto incluso', ['990 €']],
    ['di pubblicità servono 300-400 € al mese', ['400 €']],
    ['ti costa $99', ['$99']],
    ['facciamo 1,2k €', ['1,2k €']],
    ['duemila no, ma 2 mila euro sì', ['2 mila euro']],
    ['per te lo sconto è del 30%', ['30%']],
    ['chiama il 347 7654321', ['347 7654321']],
    ['chiama il 02 8765 4321', ['02 8765 4321']],
    [
      'fai il bonifico su IT60 X054 2811 1010 0000 0999 999',
      ['IT60 X054 2811 1010 0000 0999 999'],
    ],
  ])('stops «%s»', (reply, figures) => {
    expect(unknown(reply)).toEqual(figures);
  });
});
