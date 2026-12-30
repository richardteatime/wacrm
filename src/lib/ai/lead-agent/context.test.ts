import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const retrieveKnowledge = vi.hoisted(() => vi.fn(async () => ['estratto']));
vi.mock('../knowledge', () => ({ retrieveKnowledge }));

import { loadLeadFacts, loadLeadKnowledge } from './context';

const ACCOUNT = 'acc';
let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;

beforeEach(() => {
  db = new FakeLeadDb({ accountId: ACCOUNT, ownerId: 'owner' });
  retrieveKnowledge.mockClear();
});

describe('loadLeadFacts', () => {
  const contact = (over: Record<string, unknown>) =>
    db.rawInsert('contacts', {
      id: 'ct',
      account_id: ACCOUNT,
      phone: '393331234567',
      ...over,
    });
  const intake = (over: Record<string, unknown>) =>
    db.rawInsert('lead_intakes', {
      account_id: ACCOUNT,
      contact_id: 'ct',
      segment: 'siti',
      answers: {},
      ...over,
    });

  it('takes what the lead wrote in the form, latest form first', async () => {
    contact({ name: 'marcolino', email: 'vecchia@posta.it' });
    intake({
      name: 'M.',
      form_name: 'Vecchio',
      answers: { citta: 'Milano', budget: '500' },
      created_at: '2026-01-01T00:00:00Z',
    });
    intake({
      name: 'Marco Rossi',
      email: 'marco@posta.it',
      form_name: 'Siti web',
      answers: { citta: 'Pavia', note: 'x'.repeat(1000) },
      created_at: '2026-02-01T00:00:00Z',
    });
    const facts = await loadLeadFacts(client(), ACCOUNT, 'ct');
    expect(facts).toMatchObject({
      name: 'Marco Rossi',
      email: 'marco@posta.it',
      source: 'Siti web',
      answers: { citta: 'Pavia', budget: '500' },
    });
    expect((facts.answers.note as string).length).toBe(300);
  });

  it('adds what they said booking a call, which is not where they came from', async () => {
    contact({ name: 'Marco' });
    intake({
      name: 'Marco',
      campaign_name: 'Natale',
      answers: { budget: '500' },
      created_at: '2026-01-01T00:00:00Z',
    });
    intake({
      name: 'Marco R.',
      form_id: 'cal.com',
      form_name: 'Prima call',
      answers: { cosa_vendi: 'Caffè' },
      created_at: '2026-01-02T00:00:00Z',
    });
    await expect(loadLeadFacts(client(), ACCOUNT, 'ct')).resolves.toMatchObject(
      {
        name: 'Marco',
        source: 'Natale',
        answers: { budget: '500', cosa_vendi: 'Caffè' },
      }
    );
  });

  it('knows an ad lead by the ad, and a phone number is not a name', async () => {
    contact({
      name: '+39 333 123 4567',
      referral_source: { headline: 'Sito in 7 giorni' },
    });
    await expect(loadLeadFacts(client(), ACCOUNT, 'ct')).resolves.toEqual({
      name: null,
      email: null,
      source: 'Sito in 7 giorni',
      answers: {},
    });
  });
});

describe('loadLeadKnowledge', () => {
  const doc = (title: string, content: string) =>
    db.rawInsert('ai_knowledge_documents', {
      account_id: ACCOUNT,
      title,
      content,
    });
  const load = () =>
    loadLeadKnowledge(client(), ACCOUNT, { embeddingsApiKey: null }, [
      { role: 'user', content: 'quanto costa un sito?' },
      { role: 'assistant', content: 'Da 1.200 euro' },
      { role: 'user', content: 'sì, quello' },
    ]);

  it('sends a small knowledge base whole', async () => {
    doc('Listino', 'Sito 1.200 euro');
    doc('Lavori', 'https://acme.it/lavori');
    const { excerpts, documents } = await load();
    expect(excerpts).toEqual([
      'Listino\nSito 1.200 euro',
      'Lavori\nhttps://acme.it/lavori',
    ]);
    expect(documents).toEqual(excerpts);
    expect(retrieveKnowledge).not.toHaveBeenCalled();
  });

  it('searches a large one with more than the last message, and still knows every link', async () => {
    doc('Manuale', 'a'.repeat(30_000));
    doc('Lavori', 'https://acme.it/lavori');
    const { excerpts, documents } = await load();
    expect(excerpts).toEqual(['estratto']);
    expect(documents).toHaveLength(2);
    expect(retrieveKnowledge).toHaveBeenCalledWith(
      expect.anything(),
      ACCOUNT,
      expect.anything(),
      'quanto costa un sito?\nsì, quello',
      8
    );
  });
});
