import { describe, expect, it } from 'vitest';

import { canonKey as intakeCanonKey } from './intake';
import {
  LEAD_INTAKE_DISPLAY_SELECT,
  MAX_LABEL_LENGTH,
  MAX_LABEL_SOURCES,
  humanizeAnswerKey,
  readableAnswer,
  toLeadIntakeDisplay,
} from './intake-display';

const baseRow = {
  id: 'intake-1',
  form_id: '701',
  form_name: 'Ecommerce form',
  campaign_id: 'cmp-1',
  campaign_name: 'Synthetic Campaign',
  adset_id: 'as-1',
  adset_name: 'Synthetic Adset',
  ad_id: 'ad-1',
  ad_name: 'Synthetic Ad',
  segment: 'ecommerce',
  lead_created_at: '2026-01-15T10:00:00.000Z',
  created_at: '2026-01-15T10:00:05.000Z',
};

describe('LEAD_INTAKE_DISPLAY_SELECT', () => {
  it('selects only display columns and bounded label paths, never raw_payload values', () => {
    const parts = LEAD_INTAKE_DISPLAY_SELECT.split(',').map((p) => p.trim());
    expect(parts.slice(0, 13)).toEqual([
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
    ]);
    const rawParts = parts.filter((p) => p.includes('raw_payload'));
    expect(rawParts).toHaveLength(MAX_LABEL_SOURCES * 2);
    for (const p of rawParts) {
      expect(p).toMatch(
        /^(fd_label_\d+:raw_payload->field_data->\d+->>name|aq_label_\d+:raw_payload->answers->\d+->>question)$/,
      );
    }
    for (const banned of ['raw_payload', 'name', 'phone', 'email', 'tags', 'external_id', '*']) {
      expect(parts).not.toContain(banned);
    }
    expect(LEAD_INTAKE_DISPLAY_SELECT).not.toMatch(/values|->>answer|->>value/);
  });
});

describe('toLeadIntakeDisplay', () => {
  it('maps every stored answer to a row with the original Meta field_data label', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: {
        email: 'mario@example.test',
        full_name: 'Mario Finto',
        phone_number: '+39 333 1234567',
        qual_e_il_tuo_budget: 'Più di 5.000 €',
      },
      fd_label_0: 'full_name',
      fd_label_1: 'phone_number',
      fd_label_2: 'Qual è il tuo budget?',
      fd_label_3: 'email',
    });

    expect(display.answers).toEqual([
      { key: 'full_name', label: 'full_name', value: 'Mario Finto' },
      { key: 'phone_number', label: 'phone_number', value: '+39 333 1234567' },
      { key: 'qual_e_il_tuo_budget', label: 'Qual è il tuo budget?', value: 'Più di 5.000 €' },
      { key: 'email', label: 'email', value: 'mario@example.test' },
    ]);
  });

  it('uses Make answers[].question labels after field_data labels, first label wins', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: { citta: 'Milano', settore: 'Moda' },
      fd_label_0: 'Settore',
      aq_label_0: 'settore',
      aq_label_1: 'Città',
    });

    expect(display.answers).toEqual([
      { key: 'settore', label: 'Settore', value: 'Moda' },
      { key: 'citta', label: 'Città', value: 'Milano' },
    ]);
  });

  it('falls back to a humanized key and keeps stored order for answers without a label', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: { fatturato_annuo: '100k', full_name: 'Ada', budget: '' },
      fd_label_0: 'full_name',
    });

    expect(display.answers).toEqual([
      { key: 'full_name', label: 'full_name', value: 'Ada' },
      { key: 'fatturato_annuo', label: 'Fatturato annuo', value: '100k' },
      { key: 'budget', label: 'Budget', value: '' },
    ]);
  });

  it('never shows raw-only labels, oversized or non-string labels, or unknown row keys', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: { budget: '5k' },
      fd_label_0: 'budget' + '!'.repeat(MAX_LABEL_LENGTH),
      fd_label_1: 'secret_token',
      aq_label_0: { name: 'budget' },
      aq_label_1: '  Budget   mensile ',
      raw_payload: { access_token: 'EAAB-secret', budget: 'raw-value' },
      access_token: 'EAAB-secret',
      phone: '393331234567',
    } as Record<string, unknown>);

    expect(display.answers).toEqual([{ key: 'budget', label: 'Budget', value: '5k' }]);
    const serialized = JSON.stringify(display);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('raw-value');
    expect(serialized).not.toContain('393331234567');
    expect(serialized).not.toContain('!!!!');
  });

  it('accepts a label only when it canonicalizes to the stored answer key', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: { budget_mensile: '1k' },
      aq_label_0: '  Budget   mensile ',
    });
    expect(display.answers).toEqual([
      { key: 'budget_mensile', label: 'Budget mensile', value: '1k' },
    ]);
  });

  it('takes attribution only from intake columns and the submitted date from lead_created_at', () => {
    const display = toLeadIntakeDisplay({ ...baseRow, answers: {} });
    expect(display).toEqual({
      id: 'intake-1',
      formId: '701',
      formName: 'Ecommerce form',
      campaign: 'Synthetic Campaign',
      adset: 'Synthetic Adset',
      ad: 'Synthetic Ad',
      segment: 'ecommerce',
      submittedAt: '2026-01-15T10:00:00.000Z',
      answers: [],
    });
  });

  it('falls back to ids, null attribution and created_at when names or lead time are missing', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      form_name: null,
      campaign_name: null,
      adset_name: null,
      adset_id: null,
      ad_name: null,
      ad_id: null,
      lead_created_at: null,
      answers: null,
    });
    expect(display.formName).toBeNull();
    expect(display.formId).toBe('701');
    expect(display.campaign).toBe('cmp-1');
    expect(display.adset).toBeNull();
    expect(display.ad).toBeNull();
    expect(display.submittedAt).toBe('2026-01-15T10:00:05.000Z');
    expect(display.answers).toEqual([]);
  });

  it('renders non-string stored values verbatim as text', () => {
    const display = toLeadIntakeDisplay({
      ...baseRow,
      answers: { eta: 42, consenso: true },
    });
    expect(display.answers).toEqual([
      { key: 'eta', label: 'Eta', value: '42' },
      { key: 'consenso', label: 'Consenso', value: 'true' },
    ]);
  });
});

describe('readableAnswer', () => {
  it('reads what Meta wrote with underscores for spaces', () => {
    expect(readableAnswer('voglio_partire_da_zero.')).toBe('Voglio partire da zero.');
    expect(readableAnswer('sì,_anche_oggi.')).toBe('Sì, anche oggi.');
    expect(readableAnswer('da_1.000_€_a_2.000_€')).toBe('Da 1.000 € a 2.000 €');
    expect(readableAnswer('qual_è_la_tua_situazione_attuale_nel_mondo_ecommerce?')).toBe(
      'Qual è la tua situazione attuale nel mondo ecommerce?',
    );
  });

  it('leaves alone what a person typed', () => {
    for (const typed of [
      'mario_finto@example.test',
      'https://example.test/il_mio_shop',
      'vendo candele, il mio shop è candele_belle',
      'Milano',
      '',
    ]) {
      expect(readableAnswer(typed)).toBe(typed);
    }
  });
});

describe('humanizeAnswerKey', () => {
  it('turns a canonical key into a readable label', () => {
    expect(humanizeAnswerKey('phone_number')).toBe('Phone number');
    expect(humanizeAnswerKey('budget')).toBe('Budget');
  });

  it('canonicalizes labels the same way intake does', async () => {
    const { canonKey } = await import('./intake-display');
    for (const s of ['Qual è il tuo budget?', 'formId', 'Phone Number', '  Città  ', 'a--b__c']) {
      expect(canonKey(s)).toBe(intakeCanonKey(s));
    }
  });
});
