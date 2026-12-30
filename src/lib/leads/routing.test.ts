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

  it.each([
    ['ho_già_uno_store_ma_non_ottengo_i_risultati_desiderati.', 'scale'],
    ['ho_uno_store_attivo_e_voglio_migliorarlo.', 'scale'],
    ['voglio_partire_da_zero.', 'ecommerce'],
    ['ho_seguito_corsi_o_percorsi_senza_ottenere_risultati.', 'ecommerce'],
  ])('reads the answer the live form sends: %s', (answer, segment) => {
    const answers = { qual_e_la_tua_situazione_attuale_nel_mondo_ecommerce: answer };
    expect(routeLead(REAL_FORM, answers).segment).toBe(segment);
  });

  it('keeps another starting point on ecommerce', () => {
    expect(routeLead(REAL_FORM, { punto_di_partenza: 'da_zero' }).segment).toBe('ecommerce');
  });
});

describe('routeLead — website and calendar', () => {
  it.each([
    [{}, 'ecommerce'],
    [{ da_dove_parti: 'Da zero, senza idea di prodotto' }, 'ecommerce'],
    [{ da_dove_parti: 'Ho già uno store ma vendo poco' }, 'scale'],
    [
      { qual_e_il_tuo_obiettivo_principale: 'Aumentare le vendite di uno store esistente' },
      'scale',
    ],
  ])('sends the website form with %o to %s', (answers, segment) => {
    expect(routeLead('ecomvendiora.it', answers)).toEqual({
      segment,
      tags: ['form:site', `segment:${segment}`],
    });
  });

  it('keeps who only booked a call apart', () => {
    expect(routeLead('cal.com', {})).toEqual({
      segment: 'call',
      tags: ['form:call', 'segment:call'],
    });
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
