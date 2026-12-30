// Display model for stored Meta lead form submissions (T4G, S17).
//
// The contact detail shows every canonical answer stored in
// `lead_intakes.answers`. Original question labels are read from the
// Meta payload ONLY through bounded label paths
// (`raw_payload->field_data->N->>name`, `raw_payload->answers->N->>question`),
// so no raw payload value, raw-only key, credential or top-level raw key
// ever reaches the browser. Attribution comes only from intake columns.
//
// Browser-safe: no Node imports (intake.ts uses node:crypto).

/** How many field_data / answers entries are probed for a label. */
export const MAX_LABEL_SOURCES = 30;
/** Longest original label shown; longer labels fall back to the key. */
export const MAX_LABEL_LENGTH = 200;

const DISPLAY_COLUMNS = [
  'id',
  'form_id',
  'form_name',
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'segment',
  'answers',
  'lead_created_at',
  'created_at',
];

const indexes = Array.from({ length: MAX_LABEL_SOURCES }, (_, i) => i);

/** PostgREST select for the contact detail: columns + label paths only. */
export const LEAD_INTAKE_DISPLAY_SELECT = [
  ...DISPLAY_COLUMNS,
  ...indexes.map((i) => `fd_label_${i}:raw_payload->field_data->${i}->>name`),
  ...indexes.map((i) => `aq_label_${i}:raw_payload->answers->${i}->>question`),
].join(',');

export interface LeadAnswerRow {
  key: string;
  label: string;
  value: string;
}

export interface LeadIntakeDisplay {
  id: string;
  formId: string | null;
  formName: string | null;
  campaign: string | null;
  adset: string | null;
  ad: string | null;
  segment: string;
  submittedAt: string;
  answers: LeadAnswerRow[];
}

/**
 * Same canonicalization as `canonKey` in ./intake (kept in sync by a
 * parity test): "Phone Number", "formId" → "phone_number", "form_id".
 */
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

/** "phone_number" → "Phone number". */
export function humanizeAnswerKey(key: string): string {
  const words = key.split('_').filter(Boolean).join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/**
 * Meta writes the questions of a form, and the answers picked from a list,
 * with an underscore for every space: "voglio_partire_da_zero." reads
 * "Voglio partire da zero.". A sentence somebody typed has its own spaces,
 * and an address or a link is not to be touched.
 */
export function readableAnswer(value: string): string {
  return value.includes('_') && !/[\s@/]/.test(value) ? humanizeAnswerKey(value) : value;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function boundedLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const label = value.replace(/\s+/g, ' ').trim();
  if (!label || label.length > MAX_LABEL_LENGTH) return null;
  return label;
}

function answerText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

/**
 * Every stored answer as a row. Answers with a matching original label
 * come first, in the form's own question order (field_data, then Make
 * answers); the rest keep their stored order with a humanized key.
 */
function buildAnswerRows(answers: unknown, row: Record<string, unknown>): LeadAnswerRow[] {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return [];
  const stored = answers as Record<string, unknown>;

  const labels = new Map<string, string>();
  const sources = [
    ...indexes.map((i) => row[`fd_label_${i}`]),
    ...indexes.map((i) => row[`aq_label_${i}`]),
  ];
  for (const source of sources) {
    const label = boundedLabel(source);
    if (!label) continue;
    const key = canonKey(label);
    if (key && Object.hasOwn(stored, key) && !labels.has(key)) labels.set(key, label);
  }

  const rows: LeadAnswerRow[] = [];
  for (const [key, label] of labels) {
    rows.push({ key, label, value: answerText(stored[key]) });
  }
  for (const [key, value] of Object.entries(stored)) {
    if (labels.has(key)) continue;
    rows.push({ key, label: humanizeAnswerKey(key), value: answerText(value) });
  }
  return rows;
}

/** Map one `LEAD_INTAKE_DISPLAY_SELECT` row to its display model. */
export function toLeadIntakeDisplay(row: Record<string, unknown>): LeadIntakeDisplay {
  return {
    id: String(row.id),
    formId: text(row.form_id),
    formName: text(row.form_name),
    campaign: text(row.campaign_name) ?? text(row.campaign_id),
    adset: text(row.adset_name) ?? text(row.adset_id),
    ad: text(row.ad_name) ?? text(row.ad_id),
    segment: text(row.segment) ?? '',
    submittedAt: text(row.lead_created_at) ?? String(row.created_at),
    answers: buildAnswerRows(row.answers, row),
  };
}
