import { createHash, timingSafeEqual } from 'node:crypto';

import { isUuid } from '@/lib/api/v1/pagination';
import { isValidE164, parseInternationalPhone } from '@/lib/whatsapp/phone-utils';

// Meta Instant Forms lead intake (migration test, T4).
//
// Accepts the three shapes Meta/Make deliver a lead in:
//   - Graph API:  field_data: [{ name, values: [] }]
//   - Make:       answers:    [{ question, answer }]
//   - Make flat:  form fields as top-level keys
// Attribution (form/page/campaign/adset/ad) is read from top-level keys.

export const MAX_INTAKE_BODY_BYTES = 64 * 1024;
/** Shortest accepted shared secret; anything weaker fails closed. */
export const MIN_INTAKE_SECRET_LENGTH = 32;

/** "Phone Number", "phone-number", "formId" → "phone_number", "form_id". */
export function canonKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const ID_KEYS = ['leadgen_id', 'lead_id', 'id'];

export const ATTRIBUTION_FIELDS = [
  'form_id',
  'form_name',
  'page_id',
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'platform',
] as const;
export type AttributionField = (typeof ATTRIBUTION_FIELDS)[number];

/** Top-level keys that are lead metadata, never form answers. */
const METADATA_KEYS = new Set<string>([
  ...ID_KEYS,
  ...ATTRIBUTION_FIELDS,
  'created_time',
  'field_data',
  'answers',
  'is_organic',
]);

const NAME_KEYS = ['full_name', 'nome_e_cognome', 'nome_completo', 'name', 'nome'];
const PHONE_KEYS = [
  'phone_number',
  'phone',
  'telefono',
  'numero_di_telefono',
  'cellulare',
  'mobile_number',
  'whatsapp',
];
const EMAIL_KEYS = ['email', 'e_mail', 'mail', 'email_address'];

export interface NormalizedLead {
  externalId: string;
  externalIdKind: 'meta_lead_id' | 'content_hash';
  attribution: Partial<Record<AttributionField, string>>;
  leadCreatedAt: string | null;
  /** Form answers keyed by canonical field name. */
  answers: Record<string, string>;
  name: string | null;
  /** Digits-only E.164 (wacrm contact format), or null. */
  phone: string | null;
  /** True when a phone answer was present but unusable. */
  phoneInvalid: boolean;
  email: string | null;
  /** The payload exactly as received. */
  rawPayload: Record<string, unknown>;
}

type Dict = Record<string, unknown>;

function scalarToString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const parts = value
      .filter((v) => ['string', 'number', 'boolean'].includes(typeof v))
      .map((v) => String(v).trim())
      .filter(Boolean);
    return parts.length ? parts.join(', ') : null;
  }
  if (['string', 'number', 'boolean'].includes(typeof value)) {
    const s = String(value).trim();
    return s || null;
  }
  return null;
}

function collectAnswers(body: Dict): Record<string, string> {
  const answers: Record<string, string> = {};
  const push = (rawKey: unknown, value: unknown) => {
    if (typeof rawKey !== 'string') return;
    const key = canonKey(rawKey);
    const s = scalarToString(value);
    if (!key || s === null || key in answers) return;
    answers[key] = s;
  };

  const fieldData = Array.isArray(body.field_data) ? body.field_data : [];
  for (const item of fieldData) {
    if (item && typeof item === 'object') {
      const o = item as Dict;
      push(o.name, o.values ?? o.value);
    }
  }
  const answerList = Array.isArray(body.answers) ? body.answers : [];
  for (const item of answerList) {
    if (item && typeof item === 'object') {
      const o = item as Dict;
      push(o.question ?? o.name ?? o.key, o.answer ?? o.values ?? o.value);
    }
  }
  for (const [k, v] of Object.entries(body)) {
    if (METADATA_KEYS.has(canonKey(k))) continue;
    push(k, v);
  }
  return answers;
}

/**
 * Normalize a lead phone to the digits-only E.164 form wacrm stores,
 * defaulting national numbers to Italy (+39). Italian national numbers
 * start with 3 (mobile) or 0 (landline); a digits-only value already
 * starting with 39 and long enough to include it is treated as
 * international. Returns null when the number is unusable.
 */
export function normalizeLeadPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let compact = raw.trim().replace(/[\s().\-/]/g, '');
  if (compact.startsWith('00')) compact = `+${compact.slice(2)}`;
  if (compact.startsWith('+')) return parseInternationalPhone(compact);
  if (!/^\d+$/.test(compact)) return null;
  if (compact.startsWith('39') && compact.length >= 11) {
    return isValidE164(compact) ? compact : null;
  }
  if (!/^[03]/.test(compact) || compact.length < 6 || compact.length > 11) return null;
  const withCountry = `39${compact}`;
  return isValidE164(withCountry) ? withCountry : null;
}

function normalizeEmail(raw: string | null): string | null {
  if (!raw) return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function parseCreatedTime(value: unknown): string | null {
  let ms: number;
  if (typeof value === 'number' && Number.isFinite(value)) {
    ms = value < 1e12 ? value * 1000 : value;
  } else if (typeof value === 'string' && value.trim()) {
    const s = value.trim();
    ms = /^\d+$/.test(s) ? Number(s) * (s.length <= 10 ? 1000 : 1) : Date.parse(s);
  } else {
    return null;
  }
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Pure: a JSON object payload → normalized lead. */
export function normalizeLeadPayload(body: Dict): NormalizedLead {
  const topLevel = new Map<string, unknown>();
  for (const [k, v] of Object.entries(body)) {
    const key = canonKey(k);
    if (!topLevel.has(key)) topLevel.set(key, v);
  }

  const attribution: NormalizedLead['attribution'] = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const s = scalarToString(topLevel.get(field));
    if (s) attribution[field] = s.slice(0, 500);
  }

  const answers = collectAnswers(body);
  const pick = (keys: string[]) => {
    for (const k of keys) if (answers[k]) return answers[k];
    return null;
  };

  let name = pick(NAME_KEYS);
  if (!name) {
    const parts = [pick(['first_name']), pick(['last_name', 'cognome'])].filter(Boolean);
    name = parts.length ? parts.join(' ') : null;
  }
  const rawPhone = pick(PHONE_KEYS);
  const phone = normalizeLeadPhone(rawPhone);
  const email = normalizeEmail(pick(EMAIL_KEYS));

  let externalId: string | null = null;
  for (const k of ID_KEYS) {
    const s = scalarToString(topLevel.get(k));
    if (s && s.length <= 200) {
      externalId = s;
      break;
    }
  }
  const externalIdKind: NormalizedLead['externalIdKind'] = externalId
    ? 'meta_lead_id'
    : 'content_hash';
  if (!externalId) {
    const sortedAnswers = Object.keys(answers)
      .sort()
      .map((k) => [k, answers[k]]);
    const material = JSON.stringify([attribution.form_id ?? null, phone, email, sortedAnswers]);
    externalId = `content:${createHash('sha256').update(material).digest('hex')}`;
  }

  return {
    externalId,
    externalIdKind,
    attribution,
    leadCreatedAt: parseCreatedTime(topLevel.get('created_time')),
    answers,
    name: name ? name.slice(0, 200) : null,
    phone,
    phoneInvalid: Boolean(rawPhone) && !phone,
    email,
    rawPayload: body,
  };
}

/** Constant-time comparison of the presented and configured secrets. */
export function checkIntakeSecret(
  presented: string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (!presented || !expected) return false;
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export interface LeadIntakeConfig {
  secret: string;
  accountId: string;
}

/**
 * Single-account intake config from LEAD_INTAKE_SECRET and
 * LEAD_INTAKE_ACCOUNT_ID. Returns null (fail closed) when either is
 * missing, the secret is too short, or the account id is not a UUID.
 */
export function readLeadIntakeConfig(
  env: Record<string, string | undefined>
): LeadIntakeConfig | null {
  const secret = env.LEAD_INTAKE_SECRET ?? '';
  const accountId = (env.LEAD_INTAKE_ACCOUNT_ID ?? '').trim();
  if (secret.length < MIN_INTAKE_SECRET_LENGTH) return null;
  if (!isUuid(accountId)) return null;
  return { secret, accountId };
}
