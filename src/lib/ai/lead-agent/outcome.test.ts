import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const runAutomationsForTrigger = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger }));

import { applyLeadOutcome, handoffNote, type FinalOutcome } from './outcome';

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const ACCOUNT = id(1);
const CONTACT = id(2);
const CONVERSATION = id(3);
const PIPELINE = id(4);
const [NEW, QUALIFIED, WON] = [id(5), id(6), id(7)];
const SUMMARY = 'Marco ha una pizzeria e vuole un sito.';

let db: FakeLeadDb;
const apply = (outcome: FinalOutcome) =>
  applyLeadOutcome(db as unknown as SupabaseClient, {
    accountId: ACCOUNT,
    conversationId: CONVERSATION,
    contactId: CONTACT,
    outcome,
  });
const openDeal = (stage: string, over: Record<string, unknown> = {}) =>
  db.rawInsert('deals', {
    account_id: ACCOUNT,
    contact_id: CONTACT,
    pipeline_id: PIPELINE,
    stage_id: stage,
    status: 'open',
    value: 0,
    notes: null,
    ...over,
  });
const tagNames = () =>
  db.tables.contact_tags.map(
    (link) => db.tables.tags.find((tag) => tag.id === link.tag_id)?.name
  );

beforeEach(() => {
  runAutomationsForTrigger.mockClear();
  db = new FakeLeadDb({ accountId: ACCOUNT, ownerId: 'owner' });
  db.tables.accounts[0].default_currency = 'EUR';
  db.rawInsert('contacts', {
    id: CONTACT,
    account_id: ACCOUNT,
    name: 'marcolino',
    phone: '39333',
  });
  db.rawInsert('pipelines', { id: PIPELINE, account_id: ACCOUNT });
  [NEW, QUALIFIED, WON].forEach((stage, position) =>
    db.rawInsert('pipeline_stages', {
      id: stage,
      pipeline_id: PIPELINE,
      position,
    })
  );
  db.rawInsert('ai_configs', {
    account_id: ACCOUNT,
    qualified_stage_id: QUALIFIED,
  });
  db.rawInsert('ai_lead_states', {
    conversation_id: CONVERSATION,
    summary: SUMMARY,
    profile: {
      name: 'Marco Rossi',
      recommended_service: 'Sito vetrina',
      budget: 'circa 1.500 euro',
      budget_amount: 1500,
    },
  });
});

describe('the deal', () => {
  it('is created for a qualified lead, with the summary in its notes', async () => {
    await apply('qualified');
    expect(db.tables.deals).toEqual([
      expect.objectContaining({
        account_id: ACCOUNT,
        contact_id: CONTACT,
        pipeline_id: PIPELINE,
        stage_id: QUALIFIED,
        title: 'Marco Rossi · Sito vetrina',
        notes: SUMMARY,
        value: 1500,
        currency: 'EUR',
        status: 'open',
        user_id: 'owner',
      }),
    ]);
  });

  it('moves forward when the form already opened one, keeping what people wrote', async () => {
    const deal = openDeal(NEW, { notes: 'Chiamare di mattina', value: 900 });
    await apply('qualified');
    expect(db.tables.deals).toHaveLength(1);
    expect(deal).toMatchObject({
      stage_id: QUALIFIED,
      notes: `Chiamare di mattina\n\n${SUMMARY}`,
      value: 900,
    });
  });

  it('never moves back', async () => {
    const deal = openDeal(WON);
    await apply('qualified');
    expect(deal.stage_id).toBe(WON);
  });

  it('is written once even when the step runs twice', async () => {
    await apply('qualified');
    await apply('qualified');
    expect(db.tables.deals).toHaveLength(1);
    expect(db.tables.deals[0].notes).toBe(SUMMARY);
  });

  it('is not touched if it belongs to a deal already closed', async () => {
    const lost = openDeal(NEW, { status: 'lost' });
    await apply('qualified');
    expect(lost.notes).toBeNull();
    expect(db.tables.deals).toHaveLength(2);
  });

  it.each(['not_qualified', 'needs_human', 'opted_out'] as const)(
    'only gets the summary when the outcome is %s',
    async (outcome) => {
      const deal = openDeal(NEW);
      await apply(outcome);
      expect(deal).toMatchObject({
        stage_id: NEW,
        notes: SUMMARY,
        status: 'open',
      });
      expect(db.tables.deals).toHaveLength(1);
    }
  );

  it('is not created without a stage to put it in', async () => {
    db.tables.ai_configs[0].qualified_stage_id = null;
    await apply('qualified');
    expect(db.tables.deals).toHaveLength(0);
    expect(tagNames()).toEqual(['lead:qualified']);
  });
});

describe('the tag', () => {
  it('says how it ended and starts automations once', async () => {
    await apply('qualified');
    await apply('qualified');
    expect(tagNames()).toEqual(['lead:qualified']);
    expect(runAutomationsForTrigger).toHaveBeenCalledTimes(1);
  });

  it('replaces the one from an earlier chat', async () => {
    await apply('not_qualified');
    await apply('qualified');
    expect(tagNames()).toEqual(['lead:qualified']);
  });

  it('also says that a call is booked, and no longer that one was missed', async () => {
    const missed = db.rawInsert('tags', {
      account_id: ACCOUNT,
      name: 'lead:missed-call',
    });
    db.rawInsert('contact_tags', { contact_id: CONTACT, tag_id: missed.id });
    const call = db.rawInsert('appointments', {
      contact_id: CONTACT,
      starts_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await apply('needs_human');
    expect(tagNames()).toEqual(['lead:missed-call', 'lead:needs-human']);
    call.status = 'booked';
    await apply('qualified');
    expect(tagNames()).toEqual(['lead:qualified', 'lead:booked']);
  });

  it('is set even when the deal cannot be written, and the failure is reported', async () => {
    db.failInserts.deals = 1;
    await expect(apply('qualified')).rejects.toMatchObject({ code: '08006' });
    expect(tagNames()).toEqual(['lead:qualified']);
  });
});

describe('handoffNote', () => {
  it('opens with the verdict, and with the reason when it matters', () => {
    const decision = {
      summary: SUMMARY,
      handoff_reason: 'chiede un preventivo.',
    };
    expect(handoffNote({ ...decision, outcome: 'qualified' })).toBe(
      `Qualified lead. ${SUMMARY}`
    );
    expect(
      handoffNote({ ...decision, outcome: 'qualified' }, 'Tue, 12:30 PM')
    ).toBe(`Qualified lead. Call on Tue, 12:30 PM. ${SUMMARY}`);
    expect(handoffNote({ ...decision, outcome: 'needs_human' })).toBe(
      `Needs a person: chiede un preventivo. ${SUMMARY}`
    );
    expect(
      handoffNote({ ...decision, outcome: 'opted_out', handoff_reason: '' })
    ).toBe(`Does not want to be contacted. ${SUMMARY}`);
    expect(handoffNote({ ...decision, outcome: 'continue' })).toBe('');
  });
});
