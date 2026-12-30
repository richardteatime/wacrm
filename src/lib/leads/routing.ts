import { canonKey } from './intake';

// Deterministic form → segment/tag routing for the migration test.
// The synthetic-form-* entries are SYNTHETIC test configuration (see
// docs/migration-test-scope.md). `1215680477458510` is the real live form
// "VENDIORA – Lead Qualification – V1" (T4F); unknown forms stay unrouted. Routing applies the tags; the
// `segment:*` tag starts the segment welcome automation (T5).

interface AnswerRule {
  /** Canonical answer field name, e.g. "punto_di_partenza". */
  field: string;
  /** Canonical answer values that select `segment`. */
  equals: string[];
  segment: string;
}

interface FormRoute {
  /** Stable short key used in the `form:<key>` tag. */
  formKey: string;
  defaultSegment: string;
  answerRules?: AnswerRule[];
}

export const UNROUTED_SEGMENT = 'unrouted';

/** Existing store with few sales → scale (optional answer). */
const SCALE_ANSWER_RULE: AnswerRule = {
  field: 'punto_di_partenza',
  equals: ['negozio_esistente_poche_vendite'],
  segment: 'scale',
};

/** The question the live form asks instead, and the two answers of who already sells online. */
const LIVE_FORM_STORE_RULE: AnswerRule = {
  field: 'qual_e_la_tua_situazione_attuale_nel_mondo_ecommerce',
  equals: [
    'ho_gia_uno_store_ma_non_ottengo_i_risultati_desiderati',
    'ho_uno_store_attivo_e_voglio_migliorarlo',
  ],
  segment: 'scale',
};

/** The same on the website, whose questions are its own. */
const WEBSITE_STORE_RULES: AnswerRule[] = [
  {
    field: 'da_dove_parti',
    equals: ['ho_gia_uno_store_ma_vendo_poco'],
    segment: 'scale',
  },
  {
    field: 'qual_e_il_tuo_obiettivo_principale',
    equals: ['aumentare_le_vendite_di_uno_store_esistente'],
    segment: 'scale',
  },
];

/** What the calendar asks of who books a call. */
export const BOOKING_FORM_ID = 'cal.com';

export const LEAD_FORM_ROUTES: Readonly<Record<string, FormRoute>> = {
  '1215680477458510': {
    formKey: 'vendiora-v1',
    defaultSegment: 'ecommerce',
    answerRules: [LIVE_FORM_STORE_RULE, SCALE_ANSWER_RULE],
  },
  // A website form goes by the host name of its site.
  'ecomvendiora.it': {
    formKey: 'site',
    defaultSegment: 'ecommerce',
    answerRules: WEBSITE_STORE_RULES,
  },
  [BOOKING_FORM_ID]: { formKey: 'call', defaultSegment: 'call' },
  'synthetic-form-ecommerce': { formKey: 'ecommerce-a', defaultSegment: 'ecommerce' },
  'synthetic-form-scale': {
    formKey: 'scale-b',
    defaultSegment: 'ecommerce',
    answerRules: [SCALE_ANSWER_RULE],
  },
  'synthetic-form-sito': { formKey: 'sito-c', defaultSegment: 'sito' },
};

export interface LeadRoute {
  segment: string;
  tags: string[];
}

export function routeLead(
  formId: string | undefined,
  answers: Record<string, string>
): LeadRoute {
  const route = formId ? LEAD_FORM_ROUTES[formId] : undefined;
  if (!route) {
    return { segment: UNROUTED_SEGMENT, tags: [`segment:${UNROUTED_SEGMENT}`] };
  }
  let segment = route.defaultSegment;
  for (const rule of route.answerRules ?? []) {
    const answer = answers[rule.field];
    if (answer && rule.equals.includes(canonKey(answer))) {
      segment = rule.segment;
      break;
    }
  }
  return { segment, tags: [`form:${route.formKey}`, `segment:${segment}`] };
}
