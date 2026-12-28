import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { OptedOutError } from '@/lib/whatsapp/opt-out';
import { NotYetError } from '@/lib/whatsapp/sending-rules';

const h = vi.hoisted(() => ({
  db: null as unknown,
  sendLeadTemplate: vi.fn(),
  runDueLeadTurns: vi.fn(),
}));
vi.mock('../admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('./queue', () => ({ runDueLeadTurns: h.runDueLeadTurns }));
vi.mock('./send', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendLeadTemplate: h.sendLeadTemplate,
}));

import { nudgeSilentLeads, sendDueFollowUps } from './follow-ups';
import { LeadSendError } from './send';

const step = { hours: 72, template: 'ci_sei', language: 'it', variables: {} };
let db: FakeLeadDb;
/** Conversations that are due, by account. */
let due: Record<string, string[]>;

const run = () => sendDueFollowUps(30_000);
const state = (conversationId: string) =>
  db.tables.ai_lead_states.find((s) => s.conversation_id === conversationId);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-11T10:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.sendLeadTemplate.mockReset().mockResolvedValue(undefined);
  h.runDueLeadTurns.mockReset().mockResolvedValue(0);
  h.db = db = new FakeLeadDb({ accountId: 'a', ownerId: 'o' });
  db.tables.accounts.push({ id: 'b', owner_user_id: 'p' });
  db.tables.ai_configs = ['a', 'b'].map((account_id) => ({
    account_id,
    is_active: true,
    auto_reply_enabled: true,
    auto_reply_mode: 'qualify',
    followup_steps: [step],
    nudge_hours: [3, 20],
  }));
  due = { a: ['a1', 'a2'], b: ['b1'] };
  // As in migration 081: whoever is handed out counts as written to.
  db.functions.claim_ai_followup = ({ p_account_id }) => {
    const conversation_id = due[String(p_account_id)].shift();
    if (!conversation_id) return [];
    db.tables.ai_lead_states.push({
      conversation_id,
      followups_sent: ['ciao', 'ci_sei'],
      next_followup_at: '2027-01-11T22:00:00.000Z',
    });
    return [{ conversation_id, contact_id: 'ct', step, sent_before: ['ciao'] }];
  };
  return () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  };
});

describe('nudgeSilentLeads', () => {
  /** Leads who have just gone quiet, by account. */
  let quiet: Record<string, number>;
  beforeEach(() => {
    quiet = { a: 2, b: 1 };
    db.functions.enqueue_ai_nudges = ({ p_account_id }) => {
      const account = String(p_account_id);
      const found = quiet[account];
      quiet[account] = 0;
      return found;
    };
  });

  it('asks the agent about them, in what time is left', async () => {
    h.runDueLeadTurns.mockImplementation(async () => {
      expect(quiet).toEqual({ a: 0, b: 0 });
    });
    await expect(nudgeSilentLeads(30_000)).resolves.toBe(3);
    expect(h.runDueLeadTurns).toHaveBeenCalledExactlyOnceWith({
      concurrency: 3,
      budgetMs: 30_000,
    });
    await expect(nudgeSilentLeads(30_000)).resolves.toBe(0);
    expect(h.runDueLeadTurns).toHaveBeenCalledTimes(1);
  });

  it('leaves alone who is asleep, and who wants none of this', async () => {
    db.tables.accounts[0].time_zone = 'Asia/Tokyo'; // 19:00 there
    db.tables.accounts[0].send_to = '18:00:00';
    // As PostgREST compares it: an array, against '{}'.
    db.tables.ai_configs[1].nudge_hours = '{}';
    await expect(nudgeSilentLeads(30_000)).resolves.toBe(0);
    expect(quiet).toEqual({ a: 2, b: 1 });
  });

  it('counts nobody it has no time for', async () => {
    await expect(nudgeSilentLeads(-1)).resolves.toBe(0);
    expect(quiet).toEqual({ a: 2, b: 1 });
  });
});

describe('sendDueFollowUps', () => {
  it('sends everything that is due, once', async () => {
    await expect(run()).resolves.toBe(3);
    expect(h.sendLeadTemplate).toHaveBeenNthCalledWith(1, db, {
      ...step,
      accountId: 'a',
      conversationId: 'a1',
      contactId: 'ct',
    });
    expect(state('a1')).toMatchObject({
      followups_sent: ['ciao', 'ci_sei'],
    });
    await expect(run()).resolves.toBe(0);
  });

  it('writes to nobody at night, account by account', async () => {
    db.tables.accounts[0].time_zone = 'Asia/Tokyo'; // 19:00 there
    db.tables.accounts[0].send_to = '18:00:00';
    await expect(run()).resolves.toBe(1);
    expect(due).toEqual({ a: ['a1', 'a2'], b: [] });
  });

  it('only looks at agents that follow leads', async () => {
    db.tables.ai_configs[0].auto_reply_mode = 'answer';
    db.tables.ai_configs[1].is_active = false;
    await expect(run()).resolves.toBe(0);
  });

  it('starts nothing once the time is over', async () => {
    await expect(sendDueFollowUps(-1)).resolves.toBe(0);
    expect(due.a).toHaveLength(2);
  });

  it.each([
    ['someone who has just written STOP', new OptedOutError()],
    ['one that may have left', new LeadSendError('uncertain')],
  ])('goes on after %s, without a second try', async (_name, error) => {
    h.sendLeadTemplate.mockRejectedValueOnce(error);
    await expect(run()).resolves.toBe(3);
    expect(state('a1')).toMatchObject({
      followups_sent: ['ciao', 'ci_sei'],
    });
  });

  it.each([
    ['an outage', new LeadSendError('retry')],
    ['an expired token', new LeadSendError('refused')],
    ['a template that changed', new Error('a variable is missing')],
  ])('gives back what %s stopped, and the rest waits', async (_n, error) => {
    h.sendLeadTemplate.mockRejectedValueOnce(error);
    await expect(run()).resolves.toBe(1);
    expect(state('a1')).toMatchObject({
      followups_sent: ['ciao'],
      next_followup_at: '2027-01-11T11:00:00.000Z',
    });
    expect(due).toEqual({ a: ['a2'], b: [] });
  });

  it('waits for tomorrow when the day’s templates are used up', async () => {
    const tomorrow = new Date('2027-01-12T07:30:00Z');
    h.sendLeadTemplate.mockRejectedValueOnce(new NotYetError('x', tomorrow));
    await run();
    expect(state('a1')).toMatchObject({
      followups_sent: ['ciao'],
      next_followup_at: tomorrow.toISOString(),
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  it('keeps the trouble of one account to itself', async () => {
    const claim = db.functions.claim_ai_followup;
    db.functions.claim_ai_followup = (args) => {
      if (args.p_account_id === 'a') throw new Error('db');
      return claim(args);
    };
    await expect(run()).resolves.toBe(1);
  });
});
