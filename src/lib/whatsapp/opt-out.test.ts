import { beforeEach, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import {
  isSilenced,
  liftOptOut,
  mayBeAnswered,
  optOutRequest,
  recordOptOut,
  refusesTemplate,
} from './opt-out';

describe('optOutRequest', () => {
  it.each([
    'STOP',
    'stop',
    'Stop.',
    'STOP!!! 🛑',
    'stop?',
    'stop grazie',
    'Stop, per favore',
    'ok stop',
    'no grazie, stop',
    'stop stop stop',
    'STOP MESSAGGI',
    'stop ai messaggi',
    'Stop a tutto',
    'Stop basta',
    'stop, non mi interessa',
    'STOP. Abbiamo già scelto un altro fornitore',
    'STOP HO GIA RISOLTO',
    'STOP, perché mi scrivete?',
    'STOP chi vi ha dato il mio numero?',
    'STOP non mi scrivete più, chiaro?',
    'Stop alle comunicazioni',
    'Perché continuate a scrivermi? STOP',
    'stop non voglio più messaggi',
    'Stop lasciatemi stare',
    'Stop promotions',
    'Interrompi promozioni',
    'Interrompi le promozioni',
    'unsubscribe',
    'Unsubscribe me from this list',
    'opt-out',
    'cancellami',
    'Cancellatemi per cortesia',
    'disiscrivimi',
    'toglietemi',
    'Rimuovimi',
    'Mi cancelli, grazie',
    'basta messaggi',
    'Basta con questi messaggi!',
    'non voglio messaggi',
    'Non voglio più messaggi da voi',
    'lasciatemi in pace',
    'non scrivermi',
    'Non mi scrivere',
    'non scrivermi più',
    'Per favore non mi scrivete più',
    'Non mi scriva più, grazie',
    'non contattatemi',
    'Non mi contatti',
    'Non contattateci più',
    'non sono interessato, non contattatemi',
    'Ho già risolto, non scrivetemi più per piacere',
    'non mandarmi più messaggi',
    'non mi mandate più niente',
    'non mandatemi altra pubblicità',
    'no grazie, non mandarmi niente',
    'non mandatemi più messaggi, ho già comprato altrove',
    'Non disturbatemi più',
    'non mi disturbate più',
    'non scrivetemi più perché ho già risolto',
    'non inviatemi più offerte',
    'Non voglio più ricevere messaggi',
    'non desidero ricevere comunicazioni',
    'non voglio ricevere i vostri messaggi',
    'Non voglio più ricevere messaggi da voi, grazie',
    'non voglio essere contattato',
    'non voglio più essere disturbata',
    'smettila di scrivermi',
    'Smettetela di mandarmi messaggi',
    'finitela con questi messaggi',
    'togli il mio numero',
    'cancellate il mio numero dalla vostra lista',
    'potete eliminare il mio contatto',
    'toglietemi dalla lista',
    'disiscrivetemi dalla newsletter',
    'cancellami dai vostri contatti',
    'stop messaging me',
    'Please stop sending me these',
    "don't contact me again",
    'do not text me',
    'remove me from your list',
    'delete my number',
    'Ho detto stop',
    'STOPPP',
    'Non mi interessa più, stop',
    'non sono più interessata stop',
    'Non chiamatemi più STOP',
    'Siamo aperti NON STOP ma non scrivetemi più. STOP',
    'Non scrivete più',
    'non inviate più messaggi',
    'vorrei disiscrivermi',
    'come faccio a disiscrivermi?',
    'mi disiscrivo',
    'vorrei essere cancellato dalla lista',
    'voglio essere cancellata',
    'Potete togliermi dalla lista?',
    'Mi togliete dalla lista?',
    'mi potete cancellare dai vostri contatti?',
    'puoi smettere di scrivermi?',
    'Potete smetterla di mandarmi messaggi?',
    'Detener promociones',
    'Interromper promoções',
    'No me escriban más',
    'não quero receber mensagens',
    'no more messages',
  ])('takes «%s» for a STOP', (text) => {
    expect(optOutRequest(text)).toBe('yes');
  });

  it.each([
    'basta',
    'Basta così',
    'basta grazie',
    'annulla',
    'cancella',
    'annulla iscrizione',
    'smettetela',
    'cancel',
    'BAJA',
    'Parar',
    'SAIR',
  ])('takes «%s» for a STOP only after an automatic message', (text) => {
    expect(optOutRequest(text)).toBe('unsure');
  });

  it.each([
    null,
    '',
    '🙂',
    'no',
    'no grazie',
    'ok grazie',
    'fine',
    'non mi interessa',
    // Another way to reach them.
    'non contattarmi per telefono, preferisco WhatsApp',
    'non mi contattate più al telefono',
    'non chiamarmi, scrivimi qui',
    'vi chiamo io, non contattatemi',
    'non scrivetemi più via mail',
    'non mandarmi messaggi vocali, non posso ascoltarli',
    // About one thing, not about writing at all.
    'non mandarmi il preventivo oggi',
    'cancellami l’appuntamento di domani',
    'cancellami dalla lezione di domani',
    'potete togliere il mio numero dal sito?',
    'togliete il mio numero dalla scheda Google',
    'stop aspetta',
    'stop, ho cambiato idea sul colore',
    'voglio solo un sito semplice, stop',
    'VOGLIO SOLO UN SITO SEMPLICE, STOP',
    'Siamo un bar, aperti 24 ore NON STOP',
    'orario continuato Non-STOP',
    'Ho un’officina, si chiama Fast STOP',
    'STOP MOTION, quanto costa un video?',
    'STOP&GO è il mio negozio, vorrei un sito',
    'mi basta un sito semplice',
    'basta scrivervi qui per prenotare',
    'ti basta scrivermi quando è pronto',
    // Leads describing their own business.
    'non invio più preventivi a mano',
    'i clienti non smettono di scrivermi di notte',
    'vorrei smettere di scrivere i preventivi a mano',
    'non voglio pubblicità sul sito',
    'non voglio messaggi automatici, voglio rispondere io',
    'non voglio più ricevere messaggi a tutte le ore, per questo cerco un bot',
    'non mi scrivono più clienti dal sito',
    'il vecchio fornitore non mi ha più scritto',
    'I want to stop writing quotes by hand',
    'customers never stop texting me at night',
    'I need an unsubscribe button on my site',
    'posso togliere dalla rubrica chi non risponde?',
    'come fanno i clienti a disiscriversi dalla newsletter?',
    'mi avete cancellato dalla lista?',
    'potete cancellarmi l’appuntamento?',
    'posso disiscrivermi quando voglio?',
    // Not now, which is another thing.
    'non mandarmi niente per ora, vediamo dopo le feste',
    'non mi mandare messaggi adesso che sono al lavoro',
    'non scrivermi più a quest’ora, sentiamoci domani',
    'per il momento non contattatemi',
    "don't message me before 9am",
    // No bother at all.
    'figurati, non mi disturbi',
    'non mi disturbate affatto',
    // Complaining about silence.
    'perché non mi scrivete',
    'come mai non mi contattate più',
    'ma non mi scrivete più?',
    'non mi avete più scritto',
    // Too long to be an order: somebody will read it.
    'guarda io in questo momento ho cambiato agenzia, quindi fino a marzo non scrivermi più che poi ci risentiamo noi',
  ])('does not take «%s» for a STOP', (text) => {
    expect(optOutRequest(text)).toBeNull();
  });
});

describe('what a mark allows', () => {
  const at = '2026-12-28T10:00:00.000Z';
  const stop = { opted_out_at: at, opted_out_via: 'message' as const };
  const noMarketing = { opted_out_at: at, opted_out_via: 'whatsapp' as const };
  const nothing = { opted_out_at: null, opted_out_via: null };

  it('silences bots after a STOP, not after a refusal of marketing', () => {
    expect(isSilenced(stop)).toBe(true);
    expect(isSilenced({ ...stop, opted_out_via: 'ai' })).toBe(true);
    expect(isSilenced({ ...stop, opted_out_via: 'team' })).toBe(true);
    expect(isSilenced(noMarketing)).toBe(false);
    expect(isSilenced(nothing)).toBe(false);
    expect(isSilenced(null)).toBe(false);
  });

  it('stops every template after a STOP, only marketing otherwise', () => {
    expect(refusesTemplate(stop, 'Utility')).toBe(true);
    expect(refusesTemplate(noMarketing, 'Marketing')).toBe(true);
    expect(refusesTemplate(noMarketing, null)).toBe(true);
    expect(refusesTemplate(noMarketing, 'Utility')).toBe(false);
    expect(refusesTemplate(noMarketing, 'AUTHENTICATION')).toBe(false);
    expect(refusesTemplate(nothing, 'Marketing')).toBe(false);
  });

  it('lets a person answer only what was written after the STOP', () => {
    expect(mayBeAnswered(nothing, null)).toBe(true);
    expect(mayBeAnswered(noMarketing, null)).toBe(true);
    // The STOP itself is the last message.
    expect(mayBeAnswered(stop, at)).toBe(false);
    expect(mayBeAnswered(stop, null)).toBe(false);
    // Postgres writes the same instants in its own format.
    expect(mayBeAnswered(stop, '2026-12-28T10:00:00+00:00')).toBe(false);
    expect(mayBeAnswered(stop, '2026-12-28T10:00:01+00:00')).toBe(true);
  });

  it('gives the STOP the last word within its second', () => {
    expect(mayBeAnswered(stop, '2026-12-28T10:00:00.002+00:00')).toBe(false);
    const later = { ...stop, opted_out_at: '2026-12-28T10:00:00.900+00:00' };
    expect(mayBeAnswered(later, '2026-12-28T10:00:01+00:00')).toBe(true);
  });
});

describe('the mark', () => {
  const who = { accountId: 'a1', contactId: 'c1' };
  const at = '2026-12-28T10:00:00.000Z';
  let db: FakeLeadDb;
  const client = () => db as unknown as SupabaseClient;
  const contact = () => db.tables.contacts[0];

  beforeEach(() => {
    db = new FakeLeadDb({ accountId: 'a1', ownerId: 'owner' });
    db.rawInsert('contacts', { id: 'c1', account_id: 'a1', phone: '39333' });
  });

  it('is news only the first time', async () => {
    const stop = { ...who, via: 'message' as const, at };
    expect(await recordOptOut(client(), stop)).toBe(true);
    expect(contact()).toMatchObject({
      opted_out_at: at,
      opted_out_via: 'message',
    });
    expect(await recordOptOut(client(), stop)).toBe(false);
  });

  it('moves forward when they ask again, and never back', async () => {
    const later = '2026-12-29T10:00:00.000Z';
    await recordOptOut(client(), { ...who, via: 'ai', at });
    expect(
      await recordOptOut(client(), { ...who, via: 'message', at: later })
    ).toBe(false);
    expect(contact()).toMatchObject({
      opted_out_at: later,
      opted_out_via: 'ai',
    });
    await recordOptOut(client(), { ...who, via: 'message', at });
    expect(contact().opted_out_at).toBe(later);
  });

  it('puts a STOP above a refusal of marketing, not the other way round', async () => {
    expect(await recordOptOut(client(), { ...who, via: 'whatsapp', at })).toBe(
      true
    );
    expect(await recordOptOut(client(), { ...who, via: 'message' })).toBe(true);
    expect(contact().opted_out_via).toBe('message');
    expect(await recordOptOut(client(), { ...who, via: 'whatsapp' })).toBe(
      false
    );
    expect(contact().opted_out_via).toBe('message');
  });

  it('is lifted only where it came from, when asked', async () => {
    await recordOptOut(client(), { ...who, via: 'message', at });
    expect(await liftOptOut(client(), { ...who, via: 'whatsapp' })).toBe(false);
    expect(contact().opted_out_at).toBe(at);
    expect(await liftOptOut(client(), who)).toBe(true);
    expect(contact()).toMatchObject({
      opted_out_at: null,
      opted_out_via: null,
    });
    expect(await liftOptOut(client(), who)).toBe(false);
  });

  it('stays within the account', async () => {
    const other = { accountId: 'a2', contactId: 'c1' };
    expect(await recordOptOut(client(), { ...other, via: 'message' })).toBe(
      false
    );
    expect(contact().opted_out_at).toBeUndefined();
  });
});
