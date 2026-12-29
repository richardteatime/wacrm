import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';

/** Offers and instalments: "1.500 €", with the cents only when there are any. */
export function formatCents(cents: number, currency: string): string {
  const digits = cents % 100 === 0 ? 0 : 2;
  const options: Intl.NumberFormatOptions = {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    // Italian and Spanish leave 1500 whole by default, next to 15.000.
    useGrouping: true,
  };
  try {
    return new Intl.NumberFormat(APP_FORMAT_LOCALE, {
      ...options,
      style: 'currency',
      currency,
    }).format(cents / 100);
  } catch {
    // Not a currency code: see `formatCurrency`.
    const amount = new Intl.NumberFormat(APP_FORMAT_LOCALE, options);
    return `${currency} ${amount.format(cents / 100)}`;
  }
}

export function vatOf(cents: number, rate: number): number {
  return Math.round((cents * rate) / 100);
}

export function withVat(cents: number, rate: number): number {
  return cents + vatOf(cents, rate);
}
