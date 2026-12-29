// The contract is a text of the account, typed in Settings, with
// {{placeholders}}. Filled in twice: with what we know, for the client to
// read, then with what the client types in to sign.
//
// Its look comes from the first characters of a line: "# " is the title,
// "## " a heading, "- " a list, " | " splits it in columns.

export const BUYER_FIELDS = [
  'buyer_name',
  'buyer_tax_id',
  'buyer_address',
  'buyer_email',
  'buyer_phone',
] as const;

export const CONTRACT_FIELDS = [
  'offer_number',
  'offer_date',
  'seller_name',
  'seller_address',
  'seller_tax_id',
  'seller_representative',
  'seller_pec',
  'seller_email',
  // The certified address, or the plain one without it.
  'seller_contact',
  'privacy_url',
  'court',
  'place',
  ...BUYER_FIELDS,
  'package_name',
  'package_duration',
  'package_sheet',
  'price',
  'payment_terms',
  'signature_date',
  'signature',
] as const;
export type ContractField = (typeof CONTRACT_FIELDS)[number];
export type ContractValues = Partial<Record<ContractField, string>>;

const PLACEHOLDER = /\{\{\s*([\w-]*)\s*\}\}/g;
const BLANK = '____________________';
/** Known only once it is signed. */
const LEFT_FOR_SIGNING: readonly string[] = [
  ...BUYER_FIELDS,
  'signature_date',
  'signature',
];

function namesIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map(([, name]) => name))];
}

const isField = (name: string): name is ContractField =>
  (CONTRACT_FIELDS as readonly string[]).includes(name);

/** Placeholders that stand for nothing: a typing mistake. */
export function unknownFields(text: string): string[] {
  return namesIn(text).filter((name) => !isField(name));
}

export function usesField(text: string, field: ContractField): boolean {
  return namesIn(text).includes(field);
}

/** Those without a value stay as they are, for the next time. */
export function fillContract(text: string, values: ContractValues): string {
  return text.replace(
    PLACEHOLDER,
    (placeholder, name: string) =>
      (isField(name) && values[name]?.trim()) || placeholder
  );
}

/** What is still missing, other than what the client types in to sign. */
export function missingFields(filled: string): ContractField[] {
  return namesIn(filled)
    .filter(isField)
    .filter((field) => !LEFT_FOR_SIGNING.includes(field));
}

/** For reading: what nobody has filled in yet is a line to write on. */
export function withBlanks(filled: string): string {
  return filled.replace(PLACEHOLDER, BLANK);
}

export type ContractLine =
  | { kind: 'title' | 'heading' | 'text'; text: string }
  | { kind: 'item'; text: string }
  | { kind: 'columns'; cells: string[] };

export function contractLines(text: string): ContractLine[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): ContractLine => {
      if (line.startsWith('## ')) {
        return { kind: 'heading', text: line.slice(3) };
      }
      if (line.startsWith('# ')) return { kind: 'title', text: line.slice(2) };
      const item = /^[-•*]\s+(.*)$/.exec(line);
      if (item) return { kind: 'item', text: item[1] };
      if (line.includes(' | ')) {
        return { kind: 'columns', cells: line.split(' | ') };
      }
      return { kind: 'text', text: line };
    });
}
