import type { SupabaseClient } from '@supabase/supabase-js';
import { unknownFields } from './contract';
import { asFields, InputError, readInteger, readLink, readText } from './input';

/** Who sells, as the contract names them. */
export const SELLER_FIELDS = [
  'name',
  'address',
  'tax_id',
  'representative',
  'pec',
  'email',
  'privacy_url',
  'court',
  'place',
] as const;
export type SellerField = (typeof SELLER_FIELDS)[number];
export type Seller = Partial<Record<SellerField, string>>;

export interface SalesSettings {
  seller: Seller;
  /** Percent. 0 when prices have no VAT. */
  vat_rate: number;
  /** How many days an offer stays open. */
  offer_days: number;
  /** For how many days a private person may withdraw once they have signed. */
  withdrawal_days: number;
  payment_url: string | null;
  contract: string | null;
  /** The clauses approved one by one, with a second signature. */
  clauses: string | null;
}

export const DEFAULT_SALES_SETTINGS: SalesSettings = {
  seller: {},
  vat_rate: 0,
  offer_days: 7,
  withdrawal_days: 14,
  payment_url: null,
  contract: null,
  clauses: null,
};

export const MAX_CONTRACT_LENGTH = 60_000;

export async function loadSalesSettings(
  db: SupabaseClient,
  accountId: string
): Promise<SalesSettings> {
  const { data, error } = await db
    .from('sales_settings')
    .select(
      'seller, vat_rate, offer_days, withdrawal_days, payment_url, contract, clauses'
    )
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  return data
    ? { ...data, vat_rate: Number(data.vat_rate) }
    : DEFAULT_SALES_SETTINGS;
}

export function readSalesSettings(body: unknown): SalesSettings {
  const fields = asFields(body);
  const seller = asFields(fields.seller);
  const vat = fields.vat_rate;
  if (typeof vat !== 'number' || !(vat >= 0 && vat <= 100)) {
    throw new InputError('vatRate');
  }
  const contract = readText(fields.contract, MAX_CONTRACT_LENGTH + 1);
  if (contract.length > MAX_CONTRACT_LENGTH) {
    throw new InputError('contractTooLong', { max: MAX_CONTRACT_LENGTH });
  }
  const [unknown] = unknownFields(contract);
  if (unknown) throw new InputError('unknownField', { field: unknown });
  return {
    seller: {
      ...Object.fromEntries(
        SELLER_FIELDS.map((field) => [field, readText(seller[field], 300)])
      ),
      privacy_url: readLink(seller.privacy_url, 'privacyLink') ?? '',
    },
    vat_rate: Math.round(vat * 100) / 100,
    offer_days: readInteger(fields.offer_days, {
      min: 1,
      max: 365,
      key: 'offerDays',
    }),
    withdrawal_days: readInteger(fields.withdrawal_days, {
      min: 0,
      max: 365,
      key: 'withdrawalDays',
    }),
    payment_url: readLink(fields.payment_url, 'paymentLink'),
    contract: contract || null,
    clauses: contract ? readText(fields.clauses, 2000) || null : null,
  };
}
