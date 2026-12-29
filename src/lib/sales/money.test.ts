import { describe, expect, it } from 'vitest';
import { formatCents, vatOf, withVat } from './money';

describe('money', () => {
  it('shows the cents only when there are any', () => {
    expect(formatCents(150_000, 'EUR')).toBe('€1,500');
    expect(formatCents(162_626, 'EUR')).toBe('€1,626.26');
    expect(formatCents(0, 'EUR')).toBe('€0');
  });

  it('still shows an amount in what is not a currency', () => {
    expect(formatCents(150_050, 'euros')).toBe('euros 1,500.50');
  });

  it('adds VAT to the cent', () => {
    expect(vatOf(133_300, 22)).toBe(29_326);
    expect(withVat(133_300, 22)).toBe(162_626);
    // 0.5 of a cent goes up.
    expect(vatOf(25, 10)).toBe(3);
    expect(withVat(133_300, 0)).toBe(133_300);
  });
});
