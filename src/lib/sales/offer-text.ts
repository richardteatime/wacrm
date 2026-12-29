import { getT } from '@/lib/i18n/translate';
import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';
import { fillContract, type ContractValues } from './contract';
import { longDay, type Day } from './days';
import { formatCents } from './money';
import type { Offer } from './offers';
import type { PackageContent } from './packages';
import { INSTALLMENT_DAYS, splitPrice } from './payments';
import type { SalesSettings, Seller } from './settings';

type Terms = Pick<
  Offer,
  'price_cents' | 'vat_rate' | 'currency' | 'installments'
>;

/** "2,500 € + VAT 22%" */
export function priceText({ price_cents, vat_rate, currency }: Terms): string {
  const price = formatCents(price_cents, currency);
  if (vat_rate === 0) return price;
  return getT('Contract')('plusVat', { price, rate: vat_rate });
}

export function paymentText(terms: Terms): string {
  const t = getT('Contract');
  const { price_cents, installments, currency, vat_rate } = terms;
  if (installments === 1) return t('once');
  const each = splitPrice(price_cents, installments).map((cents, i) => {
    const amount = formatCents(cents, currency);
    return i === 0
      ? t('firstPayment', { amount })
      : t('laterPayment', { amount, days: i * INSTALLMENT_DAYS });
  });
  const list = new Intl.ListFormat(APP_FORMAT_LOCALE).format(each);
  return t(vat_rate === 0 ? 'installments' : 'installmentsPlusVat', {
    count: installments,
    list,
  });
}

/** What is in the package, and what is not, one line each. */
function packageSheet({ includes, excludes }: PackageContent): string {
  const lines = includes.map((line) => `- ${line}`);
  if (excludes) {
    lines.push(`- ${getT('Contract')('excluded', { list: excludes })}`);
  }
  return lines.join('\n');
}

/** Everything the contract says but who buys and when they sign. */
export function contractValues(
  offer: Terms & Pick<Offer, 'number' | 'package'>,
  seller: Seller,
  date: Day
): ContractValues {
  const { name, duration } = offer.package;
  return {
    offer_number: offer.number,
    offer_date: longDay(date),
    seller_name: seller.name,
    seller_address: seller.address,
    seller_tax_id: seller.tax_id,
    seller_representative: seller.representative,
    seller_pec: seller.pec,
    seller_email: seller.email,
    seller_contact: seller.pec || seller.email,
    privacy_url: seller.privacy_url,
    court: seller.court,
    place: seller.place,
    package_name: name,
    package_duration: duration,
    package_sheet: packageSheet(offer.package),
    price: priceText(offer),
    payment_terms: paymentText(offer),
  };
}

/** What is accepted when the account has no contract: the offer itself. */
function offerAlone(hasSheet: boolean): string {
  const t = getT('Contract');
  return [
    `# ${t('title', { number: '{{offer_number}}', date: '{{offer_date}}' })}`,
    '{{package_name}}',
    ...(hasSheet ? ['{{package_sheet}}'] : []),
    t('price', { price: '{{price}}', terms: '{{payment_terms}}' }),
    t('soldBy', { name: '{{seller_name}}', number: '{{seller_tax_id}}' }),
    t('accepted', { name: '{{buyer_name}}', date: '{{signature_date}}' }),
  ].join('\n');
}

/** The text to read, still without who buys and when they sign. */
export function offerContract(
  offer: Parameters<typeof contractValues>[0],
  settings: Pick<SalesSettings, 'contract' | 'seller'>,
  date: Day
): string {
  const hasSheet = packageSheet(offer.package) !== '';
  const text = settings.contract ?? offerAlone(hasSheet);
  return fillContract(text, contractValues(offer, settings.seller, date));
}
