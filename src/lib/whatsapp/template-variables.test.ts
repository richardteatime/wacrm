import { beforeEach, describe, expect, it } from 'vitest';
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
