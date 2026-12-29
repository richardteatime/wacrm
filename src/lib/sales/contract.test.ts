import { describe, expect, it } from 'vitest';
import {
  contractLines,
  fillContract,
  missingFields,
  unknownFields,
  usesField,
  withBlanks,
} from './contract';

const TEXT =
  'Between {{seller_name}} and {{ buyer_name }}, on {{signature_date}}';

describe('filling in a contract', () => {
  it('leaves what is not known for the next time', () => {
    const once = fillContract(TEXT, { seller_name: 'Seller', buyer_name: ' ' });
    expect(once).toBe(
      'Between Seller and {{ buyer_name }}, on {{signature_date}}'
    );
    expect(fillContract(once, { buyer_name: 'Marta' })).toBe(
      'Between Seller and Marta, on {{signature_date}}'
    );
    expect(withBlanks(once)).toMatch(/^Between Seller and _+, on _+$/);
  });

  it('does not fill in what somebody has typed', () => {
    const filled = fillContract('{{buyer_name}} {{price}}', {
      buyer_name: '{{price}}',
      price: '€1',
    });
    expect(filled).toBe('{{price}} €1');
  });

  it('takes values as they are written', () => {
    expect(fillContract('{{price}}', { price: "$& $1 $'" })).toBe("$& $1 $'");
  });

  it('finds what is misspelt, and what is still missing', () => {
    expect(unknownFields('{{seler_name}} {{price}} {{}}')).toEqual([
      'seler_name',
      '',
    ]);
    // The rest is for whoever signs.
    expect(missingFields(TEXT)).toEqual(['seller_name']);
    expect(usesField(TEXT, 'buyer_name')).toBe(true);
    expect(usesField(TEXT, 'buyer_tax_id')).toBe(false);
  });
});

it('gives each line of the contract its look', () => {
  const text = `# Contract

  ## 1. What
- a shop
• a call
2.1 Not a list - just text
Seller | Buyer`;
  expect(contractLines(text)).toEqual([
    { kind: 'title', text: 'Contract' },
    { kind: 'heading', text: '1. What' },
    { kind: 'item', text: 'a shop' },
    { kind: 'item', text: 'a call' },
    { kind: 'text', text: '2.1 Not a list - just text' },
    { kind: 'columns', cells: ['Seller', 'Buyer'] },
  ]);
});
