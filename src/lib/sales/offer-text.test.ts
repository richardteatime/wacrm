import { describe, expect, it } from 'vitest';
import { offerContract, paymentText, priceText } from './offer-text';
import { anOffer, aPackage, SETTINGS, TODAY } from './testing/samples';

describe('the terms of an offer', () => {
  const offer = anOffer();

  it('say the price, and which VAT comes on top', () => {
    expect(priceText(offer)).toBe('€3,000 + VAT 22%');
    expect(priceText({ ...offer, vat_rate: 0 })).toBe('€3,000');
  });

  it('say when to pay', () => {
    const twice = paymentText(offer);
    expect(twice).toContain('€1,500');
    expect(twice).toContain('30 days');
    expect(twice).toContain('VAT');
    expect(paymentText({ ...offer, vat_rate: 0 })).not.toContain('VAT');
    expect(paymentText({ ...offer, installments: 1 })).not.toContain('€');
  });
});

describe('offerContract', () => {
  it('says all there is to know before signing', () => {
    const lines = offerContract(anOffer(), SETTINGS, TODAY).split('\n');
    expect(lines[0]).toBe('# Contract 2026-007 of December 29, 2026');
    // Without a certified address, the plain one.
    expect(lines[1]).toBe('Seller: Seller Ltd, hello@seller.test');
    expect(lines[2]).toContain('{{buyer_name}}, {{buyer_tax_id}}');
    expect(lines[3]).toMatch(/^Shop \| €3,000 \+ VAT 22% \| /);
    expect(lines.slice(4, 6)).toEqual(['- A shop, online', '- Four calls']);
    expect(lines[6]).toContain('the ads');
    expect(lines.at(-1)).toBe('Signed on {{signature_date}} by {{signature}}');
  });

  it('is the offer itself for an account without a contract', () => {
    const none = { ...SETTINGS, contract: null };
    const text = offerContract(anOffer(), none, TODAY);
    expect(text).toMatch(/^# .*2026-007/);
    expect(text).toContain('€3,000 + VAT 22%');
    expect(text).toContain('{{buyer_name}}');
    expect(text).toContain('Sold by Seller Ltd, tax number IT1.');
    const bare = aPackage({ includes: [], excludes: '' });
    const short = offerContract(anOffer({ package: bare }), none, TODAY);
    expect(short).not.toContain('package_sheet');
  });
});
