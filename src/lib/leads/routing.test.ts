import { describe, expect, it } from 'vitest';

import { routeLead } from './routing';

// T4F (S16): the real live form `1215680477458510`
// (VENDIORA – Lead Qualification – V1) must route like the synthetic
// scale form; unknown forms stay unrouted.

const REAL_FORM = '1215680477458510';

describe('routeLead — real VendiOra form', () => {
  it('defaults the real form to ecommerce', () => {
    expect(routeLead(REAL_FORM, { qual_e_il_tuo_budget: '1000_3000' })).toEqual({
      segment: 'ecommerce',
      tags: ['form:vendiora-v1', 'segment:ecommerce'],
    });
  });

  it('routes the real form to scale for an existing store with few sales', () => {
    expect(
      routeLead(REAL_FORM, { punto_di_partenza: 'Negozio esistente, poche vendite' })
    ).toEqual({ segment: 'scale', tags: ['form:vendiora-v1', 'segment:scale'] });
    expect(routeLead(REAL_FORM, { punto_di_partenza: 'negozio_esistente_poche_vendite' })).toEqual(
      { segment: 'scale', tags: ['form:vendiora-v1', 'segment:scale'] }
    );
  });

  it('keeps another starting point on ecommerce', () => {
    expect(routeLead(REAL_FORM, { punto_di_partenza: 'da_zero' }).segment).toBe('ecommerce');
  });
});

describe('routeLead — unchanged behaviour', () => {
  it.each([['999000111'], ['unknown-form'], [undefined]])(
    'leaves form %s unrouted',
    (formId) => {
      expect(routeLead(formId, { punto_di_partenza: 'negozio_esistente_poche_vendite' })).toEqual({
        segment: 'unrouted',
        tags: ['segment:unrouted'],
      });
    }
  );

  it('still routes the synthetic scale form', () => {
    expect(
      routeLead('synthetic-form-scale', { punto_di_partenza: 'negozio_esistente_poche_vendite' })
    ).toEqual({ segment: 'scale', tags: ['form:scale-b', 'segment:scale'] });
  });
});
