import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { fillTemplateVariables, firstName } from './template-variables';

let db: FakeLeadDb;
beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
});

function fill(
  variables: Record<string, string> | undefined,
  name: string | null = 'Marco Bianchi'
) {
  db.tables.contacts = [];
  db.rawInsert('contacts', {
    id: 'ct',
    account_id: 'acc',
    phone: '393331234567',
    name,
  });
  return fillTemplateVariables(db as unknown as SupabaseClient, {
    accountId: 'acc',
    contactId: 'ct',
    variables,
    other: (token) => (token === 'message.text' ? 'ciao\na tutti' : ''),
  });
}

describe('fillTemplateVariables', () => {
  it('sends fixed text as it is, in numeric order', async () => {
    const variables = Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [String(11 - i), `v${11 - i}`])
    );
    expect(await fill(variables)).toEqual(
      Array.from({ length: 11 }, (_, i) => `v${i + 1}`)
    );
    expect(await fill(undefined)).toEqual([]);
  });

  it('orders named variables by name, as the sender pairs them', async () => {
    expect(await fill({ when: 'b', customer: 'a' })).toEqual(['a', 'b']);
  });

  it('fills in the contact and what the caller knows', async () => {
    expect(
      await fill({
        1: '{{ contact.first_name }}',
        2: 'Sig. {{contact.name}}',
        3: '{{ message.text }}',
      })
    ).toEqual(['Marco', 'Sig. Marco Bianchi', 'ciao a tutti']);
  });

  it.each([null, '', '+39 333 1234567', '393331234567', 'info@acme.it', '...'])(
    'has something to say when the name is %j',
    async (name) => {
      expect(await fill({ 1: '{{contact.first_name}}' }, name)).toEqual(['👋']);
    }
  );
});

describe('two times to offer', () => {
  const offer = (language: string) =>
    fillTemplateVariables(db as unknown as SupabaseClient, {
      accountId: 'acc',
      contactId: 'ct',
      variables: { 1: '{{ calendar.two_times }}' },
      language,
    });
  const slots = (...times: string[]) =>
    vi.stubGlobal('fetch', async () =>
      Response.json({ data: { d: times.map((start) => ({ start })) } })
    );
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-28T09:10:00.000Z') });
    db.tables.accounts[0].booking_url = 'https://cal.com/ada/intro';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('come from the calendar, in the language of the template', async () => {
    slots('2026-12-28T17:00:00Z', '2026-12-29T11:30:00Z');
    expect(await offer('it')).toEqual([
      'oggi alle 18:00 oppure domani alle 12:30',
    ]);
    expect(await offer('en_US')).toEqual([
      'today at 18:00 or tomorrow at 12:30',
    ]);
  });

  it('are a question when the calendar has none, is down or is not there', async () => {
    slots();
    expect(await offer('it')).toEqual(['in pausa pranzo o verso sera']);
    vi.stubGlobal('fetch', async () => {
      throw new Error('down');
    });
    expect(await offer('it')).toEqual(['in pausa pranzo o verso sera']);
    db.tables.accounts[0].booking_url = null;
    expect(await offer('it')).toEqual(['in pausa pranzo o verso sera']);
  });
});

describe('firstName', () => {
  it.each([
    ['Marco Bianchi', 'Marco'],
    ['mario', 'Mario'],
    ['GIULIA VERDI', 'Giulia'],
    ['Dott. Paolo Neri', 'Paolo'],
    ['Dott.ssa Anna Neri', 'Anna'],
    ['Jo', 'Jo'],
    ['AL', 'AL'],
    ['', ''],
  ])('%s → %s', (name, first) => {
    expect(firstName(name)).toBe(first);
  });
});
