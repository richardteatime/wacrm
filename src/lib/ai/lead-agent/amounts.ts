// Figures the lead agent may write. Models fill a gap with a likely price, a
// discount or a phone number, and people hold the company to it. So each one
// must be in what the business, or the lead, wrote.

const CURRENCY = String.raw`(?:€|\$|£|₩|euro?s?\b|usd\b|gbp\b|dollar[isoe]*\b|d[oó]lares\b|pounds?\b|sterline\b|원)`;
/** "1 500" as well, but not across two messages. */
const NUMBER = String.raw`\d+(?:[.,\p{Zs}]\d{3})*(?:[.,]\d{1,2})?(?!\d)`;
const THOUSANDS = String.raw`(?:\s?(?:k|mila|mil)\b)?`;
const AMOUNT_RE = new RegExp(
  `${CURRENCY}\\s?(${NUMBER})(${THOUSANDS})|(${NUMBER})(${THOUSANDS})\\s?${CURRENCY}`,
  'giu'
);
/** In what we were given: "da 800 a 1.500 €", "1490 + IVA". */
const ANY_NUMBER_RE = new RegExp(`(${NUMBER})(${THOUSANDS})`, 'giu');
const PERCENT_RE = new RegExp(`(${NUMBER})\\s?%`, 'gu');
/** Other percentages are not promises: "100% online". */
const DISCOUNT_RE = /\bscont(?!r)|discount|descuent|descont|\boff\b|할인/i;
const PHONE_RE =
  /(?:\+|\b0)\d(?:[\s./-]?\d){7,13}\b|\b\d{3}[\s.-]?\d{3}[\s.-]?\d{3,4}\b/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{2,4}){3,8}\b/g;
const DATE_RE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g;

/** "1.500,00", "1,500", "1 500" and "1,5k" are the same 1500. */
function toNumber(written: string, thousands = ''): number {
  const plain = written.replace(/[.,\s](?=\d{3}(?!\d))/g, '').replace(',', '.');
  return Number(plain) * (thousands.trim() ? 1000 : 1);
}

interface Figure {
  written: string;
  /** Comparable form. */
  value: string;
}

function amountsIn(text: string): Figure[] {
  return Array.from(text.matchAll(AMOUNT_RE), (match) => ({
    written: match[0].trim(),
    value: String(toNumber(match[1] ?? match[3], match[2] ?? match[4])),
  }));
}

function percentsIn(text: string): Figure[] {
  return Array.from(text.matchAll(PERCENT_RE), ([written, number]) => ({
    written,
    value: String(toNumber(number)),
  }));
}

const digitsOf = (text: string) => text.replace(/\D/g, '');
const squeezed = (text: string) => text.replace(/\s/g, '').toUpperCase();

/** Prices, discounts, phone and account numbers of `reply` that appear
 *  nowhere in `sources`, as they are written there. */
export function findUnknownFigures(reply: string, sources: string[]): string[] {
  // Lead Ads writes the answers of a form as "da_500_€_a_1.000_€".
  const given = sources.join('\n').replace(/_/g, ' ');
  const known = new Set(
    Array.from(given.matchAll(ANY_NUMBER_RE), ([, number, thousands]) =>
      String(toNumber(number, thousands))
    ).concat('0')
  );
  const isNew = ({ value }: Figure) => !known.has(value);
  const amounts = amountsIn(reply).filter(isNew);
  const discounts = DISCOUNT_RE.test(reply)
    ? percentsIn(reply).filter(isNew)
    : [];

  const codes = squeezed(given);
  const ibans = (reply.match(IBAN_RE) ?? []).filter(
    (iban) => !codes.includes(squeezed(iban))
  );
  const digits = digitsOf(given);
  const phones = (
    reply.replace(IBAN_RE, ' ').replace(DATE_RE, ' ').match(PHONE_RE) ?? []
  )
    // With or without the prefix of the country.
    .filter((phone) => !digits.includes(digitsOf(phone).slice(-9)));

  return [
    ...new Set([
      ...[...amounts, ...discounts].map(({ written }) => written),
      ...ibans,
      ...phones.map((phone) => phone.trim()),
    ]),
  ];
}
