import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({ after: vi.fn(), runDueLeadTurns: vi.fn() }));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('./queue', () => ({ runDueLeadTurns: h.runDueLeadTurns }));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(),
}));

import { BOOKED_TAG, setCallTag } from '@/lib/calendar/appointments';
import { loadPastCall, planMissedCall, reportMissedCall } from './missed-call';

const CONTACT = '11111111-1111-4111-8111-111111111111';
const CALL = {
  id: 'call',
  accountId: 'acc',
  contactId: CONTACT,
  start: '2026-12-28T14:00:00.000Z',
};
/** Eight thirty in the morning in Rome, when the hours open. */
const MORNING = '2026-12-29T07:30:00.000Z';
const TEMPLATE = { template: 'missed_call', language: 'it', variables: {} };

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;
const plan = () => planMissedCall(client(), CALL);
const chat = () => db.tables.conversations[0];
const settings = () => db.tables.ai_configs[0];
const row = () => db.tables.message_templates[0];
const tags = () =>
  db.tables.contact_tags.map(
    (link) => db.tables.tags.find((tag) => tag.id === link.tag_id)?.name
  );
const add = (starts_at: string, status: string, over = {}) =>
  db.rawInsert('appointments', {
    account_id: 'acc',
    contact_id: CONTACT,
    starts_at,
    status,
    ...over,
  });
/** Too long ago for a message in our own words. */
function takesTemplate(missed_call_template: unknown = TEMPLATE) {
  chat().last_inbound_at = '2026-12-27T10:00:00.000Z';
  settings().missed_call_template = missed_call_template;
}

beforeEach(() => {
  // Four in the afternoon in Rome, an hour after the call.
  vi.useFakeTimers({ now: Date.parse('2026-12-28T15:00:00.000Z') });
  h.after.mockReset();
  h.runDueLeadTurns.mockReset().mockResolvedValue(1);
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('contacts', { id: CONTACT, account_id: 'acc', phone: '39333' });
  db.rawInsert('conversations', {
    account_id: 'acc',
    contact_id: CONTACT,
    last_inbound_at: '2026-12-28T10:00:00.000Z',
    contact: { opted_out_at: null, opted_out_via: null },
  });
  db.rawInsert('ai_configs', {
    account_id: 'acc',
    is_active: true,
    auto_reply_enabled: true,
    auto_reply_mode: 'qualify',
    missed_call_template: null,
  });
  db.rawInsert('message_templates', {
    user_id: 'owner',
    account_id: 'acc',
    name: 'missed_call',
    language: 'it',
    body_text: 'Ci riproviamo?',
    category: 'Marketing',
    status: 'APPROVED',
  });
  add(CALL.start, 'booked', { id: 'call', external_id: 'u1' });
  return () => vi.useRealTimers();
});

describe('loadPastCall', () => {
  const load = (accountId = 'acc') =>
    loadPastCall(client(), accountId, 'id', 'call');

  it('knows it by our id, or by the one of Cal.com', async () => {
    await expect(load()).resolves.toEqual(CALL);
    await expect(
      loadPastCall(client(), 'acc', 'external_id', 'u1')
    ).resolves.toEqual(CALL);
    // Marked already: saying it again is not an error.
    db.tables.appointments[0].status = 'no_show';
    await expect(load()).resolves.toEqual(CALL);
  });

  it.each([
    ['still ahead', { starts_at: '2026-12-28T15:01:00.000Z' }],
    ['cancelled', { status: 'cancelled' }],
    ['never confirmed', { status: 'requested' }],
    ['of another account', { account_id: 'other' }],
  ])('leaves out one that is %s', async (_name, over) => {
    Object.assign(db.tables.appointments[0], over);
    await expect(load()).resolves.toBeNull();
  });
});

describe('planMissedCall', () => {
  it('leaves the words to the agent while WhatsApp takes them', async () => {
    await expect(plan()).resolves.toEqual({ by: 'agent', at: null });
  });

  it('waits for the hours, and may need a template by then', async () => {
    vi.setSystemTime('2026-12-28T21:00:00.000Z');
    await expect(plan()).resolves.toEqual({ by: 'agent', at: MORNING });
    settings().missed_call_template = TEMPLATE;
    // Within a day now, no longer in the morning.
    chat().last_inbound_at = '2026-12-28T07:00:00.000Z';
    await expect(plan()).resolves.toEqual({
      by: 'template',
      at: MORNING,
      template: 'missed_call',
    });
  });

  it('sends only a template that Meta has approved', async () => {
    takesTemplate(null);
    const none = { by: null, why: 'no_template' };
    await expect(plan()).resolves.toEqual(none);
    takesTemplate();
    await expect(plan()).resolves.toMatchObject({ by: 'template', at: null });
    row().status = 'PAUSED';
    await expect(plan()).resolves.toEqual(none);
    Object.assign(row(), { status: 'APPROVED', language: 'it_IT' });
    await expect(plan()).resolves.toEqual(none);
  });

  it('writes to nobody who asked us not to', async () => {
    const silent = { by: null, why: 'opted_out' };
    const since = '2026-12-28T10:00:00.000Z';
    chat().contact = { opted_out_at: since, opted_out_via: 'message' };
    await expect(plan()).resolves.toEqual(silent);
    // Only promotions are off, and this template counts as one.
    chat().contact = { opted_out_at: since, opted_out_via: 'whatsapp' };
    await expect(plan()).resolves.toMatchObject({ by: 'agent' });
    takesTemplate();
    await expect(plan()).resolves.toEqual(silent);
    row().category = 'Utility';
    await expect(plan()).resolves.toMatchObject({ by: 'template' });
  });

  it('leaves to people whoever has an offer', async () => {
    db.rawInsert('offers', {
      account_id: 'acc',
      contact_id: CONTACT,
      sent_at: '2026-12-28T14:30:00.000Z',
      withdrawn_at: null,
    });
    await expect(plan()).resolves.toEqual({ by: null, why: 'has_offer' });
  });

  it('does nothing while the agent is off', async () => {
    settings().auto_reply_mode = 'answer';
    await expect(plan()).resolves.toEqual({ by: null, why: 'agent_off' });
  });

  it.each([
    ['there is no chat', () => (db.tables.conversations = [])],
    ['they have another one', () => add(MORNING, 'booked')],
    ['it was days ago', () => vi.setSystemTime('2026-12-31T15:00:00.000Z')],
  ])('has nothing to say when %s', async (_name, arrange) => {
    arrange();
    await expect(plan()).resolves.toEqual({ by: null, why: null });
  });
});

describe('reportMissedCall', () => {
  /** What `mark_call_missed` was told. */
  let marked: Record<string, unknown>[];
  const report = () => reportMissedCall(client(), CALL);

  beforeEach(async () => {
    marked = [];
    db.functions.mark_call_missed = (args) => {
      marked.push(args);
      return args.p_delay_ms === null ? null : 'conv';
    };
    await setCallTag(client(), CALL, BOOKED_TAG);
  });

  it('marks it, tags the contact and lets the agent write', async () => {
    await report();
    expect(marked).toEqual([
      { p_account_id: 'acc', p_appointment_id: 'call', p_delay_ms: 0 },
    ]);
    expect(tags()).toEqual(['lead:missed-call']);
    expect(h.after).toHaveBeenCalledTimes(1);
    await h.after.mock.calls[0][0]();
    expect(h.runDueLeadTurns).toHaveBeenCalledWith({ conversationId: 'conv' });
  });

  it('lets it write only when the hours open', async () => {
    vi.setSystemTime('2026-12-28T21:00:00.000Z');
    await report();
    expect(marked).toMatchObject([{ p_delay_ms: 10.5 * 3_600_000 }]);
  });

  it('only marks it when nobody is to write', async () => {
    settings().is_active = false;
    await report();
    expect(marked).toMatchObject([{ p_delay_ms: null }]);
    expect(tags()).toEqual(['lead:missed-call']);
    expect(h.after).not.toHaveBeenCalled();
  });

  it('leaves the tag of who has another call', async () => {
    add(MORNING, 'booked');
    await report();
    expect(marked).toHaveLength(1);
    expect(tags()).toEqual(['lead:booked']);
  });

  it('can be said again when the tag did not make it', async () => {
    db.failInserts.contact_tags = 1;
    await expect(report()).rejects.toThrow();
    expect(marked).toEqual([]);
    await report();
    expect(tags()).toEqual(['lead:missed-call']);
    expect(marked).toHaveLength(1);
  });
});
