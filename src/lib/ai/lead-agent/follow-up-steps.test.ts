import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { parseFollowUpSteps } from './follow-up-steps';
import { LeadSettingsError } from './settings-error';

let db: FakeLeadDb;
const parse = (raw: unknown) =>
  parseFollowUpSteps(db as unknown as SupabaseClient, 'a', raw);
const template = (row: Record<string, unknown>) => ({
  id: String(row.name),
  user_id: 'o',
  account_id: 'a',
  language: 'it',
  body_text: 'Ci sei?',
  ...row,
});
const step = (patch: Record<string, unknown> = {}) => ({
  hours: 48,
  template: 'plain',
  language: 'it',
  variables: {},
  ...patch,
});

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'a', ownerId: 'o' });
  db.tables.message_templates = [
    template({ name: 'plain' }),
    template({ name: 'hello', body_text: 'Ciao {{1}}, {{2}}?' }),
    template({ name: 'code', header_type: 'text', header_content: '{{1}}' }),
    template({ name: 'theirs', account_id: 'b' }),
    ...['tips', 'video', 'goodbye'].map((name) => template({ name })),
  ];
});

describe('parseFollowUpSteps', () => {
  it('keeps only what is used', async () => {
    const greeting = {
      '1': ' {{ contact.first_name }} ',
      '2': 'va bene {{calendar.two_times}}',
      '3': 'left over from another template',
    };
    await expect(
      parse([
        step({ surprise: true }),
        step({ hours: 72, template: 'hello', variables: greeting }),
      ])
    ).resolves.toEqual([
      step(),
      step({
        hours: 72,
        template: 'hello',
        variables: {
          '1': '{{ contact.first_name }}',
          '2': 'va bene {{calendar.two_times}}',
        },
      }),
    ]);
  });

  it('reach four weeks of silence', async () => {
    const steps = [
      step(),
      step({ hours: 72, template: 'hello', variables: { '1': 'a', '2': 'b' } }),
      step({ hours: 168, template: 'tips' }),
      step({ hours: 336, template: 'video' }),
      step({ hours: 672, template: 'goodbye' }),
    ];
    await expect(parse(steps)).resolves.toEqual(steps);
  });

  it('may be emptied', async () => {
    await expect(parse([])).resolves.toEqual([]);
  });

  it.each([
    ['something else', 'soon', 'at most 5'],
    [
      'too many',
      [12, 24, 36, 48, 60, 72].map((hours) => step({ hours })),
      'at most 5',
    ],
    ['nothing in particular', [null], 'Follow-up 1'],
    ['a fraction of an hour', [step({ hours: 48.5 })], 'from 12 to 720'],
    ['text for the hours', [step({ hours: '48' })], 'from 12 to 720'],
    ['months of silence', [step({ hours: 721 })], 'from 12 to 720'],
    ['two at once', [step(), step({ hours: 50 })], 'from 60 to 720'],
    ['the same twice', [step(), step({ hours: 72 })], 'already used'],
    ['no template', [step({ template: '' })], 'choose a template'],
    ['an unknown language', [step({ language: 'it_IT' })], 'choose a template'],
    ['a template of others', [step({ template: 'theirs' })], 'choose'],
    [
      'an empty variable',
      [step({ template: 'hello', variables: { '1': 'x', '2': ' ' } })],
      '{{2}}',
    ],
    [
      'a token nobody can fill in',
      [step({ template: 'hello', variables: { '1': '{{ name }}', '2': 'x' } })],
      '{{1}}',
    ],
    [
      'a title that changes every time',
      [step({ template: 'code' })],
      'cannot be sent automatically',
    ],
  ])('refuses %s', async (_name, raw, message) => {
    const error = await parse(raw).catch((err) => err);
    expect(error).toBeInstanceOf(LeadSettingsError);
    expect(error.message).toContain(message);
  });
});
