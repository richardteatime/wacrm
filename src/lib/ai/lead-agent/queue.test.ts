import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { MetaApiError } from '@/lib/whatsapp/meta-api';
import { OptedOutError } from '@/lib/whatsapp/opt-out';
import { AiError, type AiConfig } from '../types';
import { LeadSendError } from './send';
import type { LeadMessage } from './messages';
import type { LeadTurn, LeadTurnInput } from './turn';

// The database functions are checked for real in
// supabase/ci/ai-lead-agent-checks.sql; here they are minimal stand-ins, and
// what is checked is what the runner does around them.

const h = vi.hoisted(() => ({
  db: null as unknown,
  loadAiConfig: vi.fn(),
  decideLeadTurn: vi.fn(),
  decideNudge: vi.fn(),
  sendLeadMessage: vi.fn(),
  typingMs: vi.fn(),
  applyLeadOutcome: vi.fn(),
  notifyLeadOutcome: vi.fn(),
  notifyAiStopped: vi.fn(),
  checkRateLimit: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
}));
vi.mock('../admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('../config', () => ({ loadAiConfig: h.loadAiConfig }));
vi.mock('./turn', () => ({
  decideLeadTurn: h.decideLeadTurn,
  decideNudge: h.decideNudge,
}));
vi.mock('./send', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendLeadMessage: h.sendLeadMessage,
}));
vi.mock('./messages', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  typingMs: h.typingMs,
}));
vi.mock('./outcome', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyLeadOutcome: h.applyLeadOutcome,
}));
vi.mock('@/lib/notifications/lead-outcome', () => ({
  notifyLeadOutcome: h.notifyLeadOutcome,
}));
vi.mock('@/lib/notifications/sending-alerts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifyAiStopped: h.notifyAiStopped,
}));
// Only the typing indicator asks for these here.
vi.mock('@/lib/flows/meta-send', () => ({
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: h.checkRateLimit,
  RATE_LIMITS: { aiAutoReplyAccount: {} },
}));

import { queueLostTurns, reopenLastMessage, runDueLeadTurns } from './queue';

const ACCOUNT = 'acc';
const CONVERSATION = 'conv';
const JOB = 'job';
type Row = Record<string, unknown>;

let db: FakeLeadDb;
const job = () => db.tables.ai_turn_jobs.find((j) => j.id === JOB)!;
const conversation = () => db.tables.conversations[0];

/** The job as it waits in the queue. */
function queued(over: Row = {}) {
  db.tables.ai_turn_jobs = [
    {
      id: JOB,
      account_id: ACCOUNT,
      conversation_id: CONVERSATION,
      phase: 'decide',
      status: 'queued',
      attempts: 0,
      run_at: new Date(0).toISOString(),
      messages: null,
      sent: 0,
      outcome: null,
      created_at: '2026-01-01T10:00:00.000Z',
      ...over,
    },
  ];
}

const config: AiConfig = {
  provider: 'openai',
  model: 'm',
  baseUrl: null,
  apiKey: 'k',
  systemPrompt: 'Acme',
  isActive: true,
  autoReplyEnabled: true,
  autoReplyMaxPerConversation: 12,
  handoffAgentId: null,
  embeddingsApiKey: null,
  leadAgent: {
    criteria: null,
    qualifiedStageId: null,
    materials: [],
    nudgeHours: [],
    missedCallTemplate: null,
  },
};
const says = (...texts: string[]): LeadMessage[] =>
  texts.map((text) => ({ text }));
const decision = (over: Partial<LeadTurn> = {}): LeadTurn => ({
  profile: {},
  outcome: 'continue',
  handoff_reason: '',
  messages: says('Hai già un sito?'),
  summary: 'Vuole un sito.',
  call: null,
  ...over,
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  for (const mock of Object.values(h))
    if (vi.isMockFunction(mock)) mock.mockReset();
  h.loadAiConfig.mockResolvedValue(config);
  h.decideLeadTurn.mockResolvedValue(decision());
  h.checkRateLimit.mockReturnValue({ success: true });
  h.typingMs.mockReturnValue(0);
  h.loadAccountMetaCredentials.mockRejectedValue(new Error('no credentials'));

  db = new FakeLeadDb({ accountId: ACCOUNT, ownerId: 'owner' });
  h.db = db;
  db.tables.ai_usage_log = [];
  db.tables.conversations = [
    {
      id: CONVERSATION,
      contact_id: 'ct',
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
      ai_handoff_summary: null,
    },
  ];
  db.rawInsert('messages', {
    conversation_id: CONVERSATION,
    sender_type: 'customer',
    content_type: 'text',
    content_text: 'ciao',
    error_code: null,
    created_at: '2026-01-01T09:59:00.000Z',
  });
  queued();

  let interrupted = false;
  db.functions.claim_ai_turn_jobs = () => {
    const now = new Date().toISOString();
    const due = db.tables.ai_turn_jobs.filter(
      (j) =>
        (j.status === 'queued' && String(j.run_at) <= now) ||
        j.status === 'stalled'
    );
    return due.map((j) => {
      interrupted = j.status === 'stalled';
      j.status = 'running';
      j.attempts = Number(j.attempts) + 1;
      return {
        ...j,
        job_id: j.id,
        interrupted,
      };
    });
  };
  db.functions.commit_ai_lead_turn = ({ p_decision, p_seen_inbound }) => {
    const { outcome, messages, handoff_note } = p_decision as Row;
    db.rawInsert('ai_lead_states', {
      conversation_id: CONVERSATION,
      answered_inbound: p_seen_inbound,
      outcome,
    });
    if (outcome !== 'continue') {
      Object.assign(conversation(), {
        ai_autoreply_disabled: true,
        ai_handoff_summary: handoff_note,
      });
    }
    Object.assign(job(), {
      phase: 'send',
      messages,
      sent: 0,
      outcome,
      attempts: 1,
    });
    return 'send';
  };
});

/** The contact writes STOP, or has written it. */
function optOut() {
  conversation().contact = {
    opted_out_at: '2026-01-01T09:58:00.000Z',
    opted_out_via: 'message',
  };
}

/** Run the queue as if every pending wait had already passed. */
async function runLater() {
  job().run_at = new Date(0).toISOString();
  await runDueLeadTurns();
}

/** The same, for a job a process left `running`. */
async function runAfterCrash() {
  expect(job().status).toBe('running');
  job().status = 'stalled';
  await runDueLeadTurns();
}

/** The first matching write on `table` fails, like a dropped connection. */
function failWrite(
  table: string,
  matches: (values: Row) => boolean,
  error: unknown = new Error('connection reset')
) {
  let failed = false;
  const from = db.from.bind(db);
  vi.spyOn(db, 'from').mockImplementation((name) => {
    const query = from(name);
    if (name !== table) return query;
    for (const method of ['update', 'upsert'] as const) {
      const write = query[method].bind(query) as (values: Row) => typeof query;
      query[method] = (values: Row) => {
        if (failed || !matches(values)) return write(values);
        failed = true;
        const result = { error };
        return Object.assign(Promise.resolve(result), {
          eq: async () => result,
        }) as never;
      };
    }
    return query;
  });
}

describe('a turn that goes well', () => {
  it('decides, sends and closes the job without keeping the text', async () => {
    await expect(runDueLeadTurns()).resolves.toBe(1);
    expect(h.sendLeadMessage).toHaveBeenCalledWith(db, {
      accountId: ACCOUNT,
      conversationId: CONVERSATION,
      contactId: 'ct',
      message: { text: 'Hai già un sito?' },
      goodbye: false,
    });
    expect(job()).toMatchObject({
      status: 'done',
      messages: null,
      last_error: null,
    });
    expect(h.applyLeadOutcome).not.toHaveBeenCalled();
  });

  it('does not wait for a typing indicator that hangs', async () => {
    db.tables.messages[0].message_id = 'wamid.1';
    h.loadAccountMetaCredentials.mockReturnValue(new Promise(() => {}));
    await runDueLeadTurns();
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledTimes(1);
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  it('records the outcome and alerts someone when the chat is over', async () => {
    h.decideLeadTurn.mockResolvedValue(decision({ outcome: 'qualified' }));
    await runDueLeadTurns();
    const lead = {
      accountId: ACCOUNT,
      conversationId: CONVERSATION,
      contactId: 'ct',
    };
    expect(h.applyLeadOutcome).toHaveBeenCalledWith(db, {
      ...lead,
      outcome: 'qualified',
    });
    expect(h.notifyLeadOutcome).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ ...lead, alert: 'lead_qualified' })
    );
    expect(conversation().ai_handoff_summary).toContain('Vuole un sito.');
    expect(job()).toMatchObject({ status: 'done', phase: 'effects' });
  });

  it('does not disturb anyone for a lead that is not interested', async () => {
    h.decideLeadTurn.mockResolvedValue(
      decision({ outcome: 'opted_out', messages: [] })
    );
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(h.applyLeadOutcome).toHaveBeenCalledTimes(1);
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
  });

  it.each(['stale', 'answered', 'stopped', 'lost'])(
    'sends nothing when the commit says %s',
    async (verdict) => {
      db.functions.commit_ai_lead_turn = () => {
        job().status = 'done';
        return verdict;
      };
      await runDueLeadTurns();
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
    }
  );
});

describe('a call booked in the chat', () => {
  const HOUR = 3_600_000;
  const start = new Date(
    Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR
  ).toISOString();
  const fetchMock = vi.fn();
  const answer = (body: unknown) =>
    fetchMock.mockResolvedValueOnce(Response.json(body));

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    db.tables.accounts[0].booking_url = 'https://cal.com/ada/intro';
    Object.assign(conversation(), { account_id: ACCOUNT });
    db.rawInsert('contacts', {
      id: 'ct',
      account_id: ACCOUNT,
      name: 'Marco',
      phone: '39333',
      email: null,
    });
    db.rawInsert('profiles', {
      account_id: ACCOUNT,
      user_id: 'owner',
      account_role: 'owner',
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is booked for this contact, and announced instead of the lead', async () => {
    answer({ data: { day: [{ start }] } });
    answer({ data: { uid: 'u1', status: 'accepted' } });
    h.decideLeadTurn.mockImplementation(async (input: LeadTurnInput) => {
      expect(input.calendar).toMatchObject({
        openings: [start],
        appointment: null,
      });
      const call = { start, name: 'Marco', email: 'marco@acme.it' };
      await expect(input.book(input.calendar!, call)).resolves.toEqual({
        status: 'booked',
      });
      return decision({ outcome: 'qualified', call: start });
    });
    await runDueLeadTurns();
    expect(db.tables.appointments).toMatchObject([
      { contact_id: 'ct', starts_at: start, status: 'booked' },
    ]);
    expect(conversation().ai_handoff_summary).toMatch(
      /^Qualified lead\. Call on .+\. Vuole un sito\.$/
    );
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
    expect(db.tables.notifications).toMatchObject([
      { user_id: 'owner', type: 'appointment_booked' },
    ]);
  });

  /** The model wants to book, but `meanwhile` something happened. */
  function bookAfter(meanwhile: () => void) {
    fetchMock.mockImplementation(async () =>
      Response.json({ data: { day: [{ start }] } })
    );
    h.decideLeadTurn.mockImplementationOnce(async (input: LeadTurnInput) => {
      meanwhile();
      const call = { start, name: 'Marco', email: 'marco@acme.it' };
      await input.book(input.calendar!, call);
      return decision({ outcome: 'qualified', call: start });
    });
  }

  it.each<[string, () => void]>([
    ['they wrote STOP', optOut],
    [
      'a person took the chat',
      () => (conversation().assigned_agent_id = 'sara'),
    ],
  ])('is not booked if %s meanwhile', async (_name, meanwhile) => {
    bookAfter(meanwhile);
    await runDueLeadTurns();
    expect(job().status).toBe('cancelled');
    expect(db.tables.appointments ?? []).toEqual([]);
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('is not booked if they wrote something else: that is read first', async () => {
    bookAfter(() =>
      db.rawInsert('messages', {
        conversation_id: CONVERSATION,
        sender_type: 'customer',
        content_type: 'text',
        content_text: 'anzi no, meglio alle 18',
        error_code: null,
        created_at: '2026-01-01T10:01:00.000Z',
      })
    );
    let attempts: unknown;
    h.decideLeadTurn.mockImplementation(async () => {
      attempts = job().attempts;
      return decision();
    });
    await runDueLeadTurns();
    expect(attempts).toBe(1); // nothing had failed
    expect(db.tables.appointments ?? []).toEqual([]);
    expect(h.decideLeadTurn).toHaveBeenCalledTimes(2);
    expect(h.decideLeadTurn.mock.calls[1][0].messages.at(-1)).toMatchObject({
      content: 'anzi no, meglio alle 18',
    });
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  describe('when the agent was stopped right after', () => {
    beforeEach(() => {
      db.functions.commit_ai_lead_turn = () => {
        job().status = 'cancelled';
        return 'stopped';
      };
      h.decideLeadTurn.mockResolvedValue(
        decision({ outcome: 'qualified', call: start })
      );
      fetchMock.mockImplementation(async () => Response.json({ data: {} }));
    });

    it('is announced all the same', async () => {
      await runDueLeadTurns();
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
      expect(db.tables.notifications).toMatchObject([
        { user_id: 'owner', type: 'appointment_booked' },
      ]);
    });

    it('is not announced twice, if it dates from an earlier turn', async () => {
      db.rawInsert('appointments', {
        contact_id: 'ct',
        starts_at: start,
        status: 'booked',
      });
      await runDueLeadTurns();
      expect(h.decideLeadTurn).toHaveBeenCalledTimes(1);
      expect(db.tables.notifications ?? []).toEqual([]);
    });
  });

  it('is remembered by the next turn, which offers no other', async () => {
    db.rawInsert('appointments', {
      contact_id: 'ct',
      starts_at: start,
      status: 'booked',
    });
    await runDueLeadTurns();
    expect(h.decideLeadTurn.mock.calls[0][0].calendar).toMatchObject({
      openings: [],
      appointment: { starts_at: start },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is not what an answer waits for when Cal.com is down', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    await runDueLeadTurns();
    expect(h.decideLeadTurn.mock.calls[0][0].calendar).toMatchObject({
      openings: [],
    });
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  it('leaves the email address on the contact, unless there was one', async () => {
    const contact = db.tables.contacts[0];
    const email = 'marco@acme.it';
    fetchMock.mockImplementation(async () => Response.json({ data: {} }));
    h.decideLeadTurn.mockResolvedValue(decision({ profile: { email } }));
    await runDueLeadTurns();
    expect(contact.email).toBe(email);
    contact.email = 'info@acme.it';
    queued();
    await runDueLeadTurns();
    expect(contact.email).toBe('info@acme.it');
  });
});

describe('a turn that should not run', () => {
  it.each<[string, () => void]>([
    ['the AI is off', () => h.loadAiConfig.mockResolvedValue(null)],
    [
      'the account went back to plain answers',
      () =>
        h.loadAiConfig.mockResolvedValue({ ...config, leadAgent: undefined }),
    ],
    [
      'a person owns the chat',
      () => (conversation().assigned_agent_id = 'sara'),
    ],
    [
      'the agent was paused there',
      () => (conversation().ai_autoreply_disabled = true),
    ],
    [
      'a flow is talking to the lead',
      () =>
        db.rawInsert('flow_runs', {
          account_id: ACCOUNT,
          contact_id: 'ct',
          status: 'active',
        }),
    ],
  ])('is cancelled when %s', async (_name, arrange) => {
    arrange();
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(job().status).toBe('cancelled');
  });

  it('does not pay for a message already answered', async () => {
    db.rawInsert('ai_lead_states', {
      conversation_id: CONVERSATION,
      answered_inbound: 1,
    });
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(job().status).toBe('done');
  });

  it('waits its turn over the account limit, without using up an attempt', async () => {
    h.checkRateLimit.mockReturnValue({ success: false });
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'queued', attempts: 0 });
    h.checkRateLimit.mockReturnValue({ success: true });
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  it('waits for a voice note to become text, then answers it', async () => {
    h.loadAiConfig.mockResolvedValue({
      ...config,
      transcriptionModel: 'gpt-transcribe',
    });
    const voice = db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type: 'customer',
      content_type: 'audio',
      content_text: null,
      error_code: null,
    });
    await runDueLeadTurns();
    expect(job()).toMatchObject({
      status: 'queued',
      attempts: 0,
      last_error: 'listening',
    });
    expect(h.decideLeadTurn).not.toHaveBeenCalled();

    voice.content_text = 'Vorrei un sito';
    await runLater();
    expect(h.decideLeadTurn.mock.calls[0][0].messages.at(-1).content).toBe(
      '[messaggio vocale] Vorrei un sito'
    );
    expect(job().status).toBe('done');
  });

  it('does not wait where voice notes are not transcribed', async () => {
    db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type: 'customer',
      content_type: 'audio',
      content_text: null,
      error_code: null,
    });
    await runDueLeadTurns();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });
});

describe('when the AI is down', () => {
  const outage = new AiError('giù', { code: 'timeout' });

  it('tries again by itself and answers once', async () => {
    h.decideLeadTurn
      .mockRejectedValueOnce(outage)
      .mockRejectedValueOnce(outage);
    await runDueLeadTurns();
    expect(job()).toMatchObject({
      status: 'queued',
      attempts: 1,
      last_error: 'timeout',
    });
    expect(Date.parse(String(job().run_at))).toBeGreaterThan(Date.now());
    await runLater();
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'done', last_error: null });
  });

  it('calls a person when it does not come back', async () => {
    h.decideLeadTurn.mockRejectedValue(outage);
    db.rawInsert('ai_configs', {
      account_id: ACCOUNT,
      handoff_agent_id: 'sara',
    });
    db.rawInsert('ai_lead_states', {
      conversation_id: CONVERSATION,
      answered_inbound: 0,
      summary: 'Marco vuole un sito.',
      outcome: 'continue',
    });
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(conversation().ai_autoreply_disabled).toBe(false);
      await runLater();
    }
    expect(conversation()).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'sara',
      ai_handoff_summary: expect.stringMatching(
        /did not respond.*Marco vuole un sito\./
      ),
    });
    expect(db.tables.ai_lead_states[0]).toMatchObject({
      outcome: 'needs_human',
    });
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(h.notifyLeadOutcome).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ alert: 'lead_needs_human' })
    );
    expect(job().status).toBe('done');
  });

  it('has the reason looked at from the first time', async () => {
    const refused = new AiError('no credit', { code: 'out_of_credit' });
    h.decideLeadTurn.mockRejectedValue(refused);
    await runDueLeadTurns();
    expect(h.notifyAiStopped).toHaveBeenCalledWith(db, ACCOUNT, refused);
    expect(job()).toMatchObject({ status: 'queued', attempts: 1 });
  });

  it('leaves the chat alone if a person stepped in meanwhile', async () => {
    h.decideLeadTurn.mockImplementation(async () => {
      conversation().assigned_agent_id = 'luca';
      throw outage;
    });
    job().attempts = 4;
    await runDueLeadTurns();
    expect(conversation()).toMatchObject({
      assigned_agent_id: 'luca',
      ai_handoff_summary: null,
    });
    expect(job().status).toBe('cancelled');
  });

  it('gives way to the turn queued by a newer message', async () => {
    h.decideLeadTurn.mockRejectedValue(outage);
    failWrite('ai_turn_jobs', (v) => v.status === 'queued', { code: '23505' });
    await runDueLeadTurns();
    expect(job().status).toBe('done');
  });

  it('does not run forever a turn that keeps killing the process', async () => {
    queued({ status: 'stalled', attempts: 5 });
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(conversation().ai_autoreply_disabled).toBe(true);
  });

  it.each<[string, string, (values: Row) => boolean]>([
    ['noting why', 'ai_lead_states', () => true],
    ['pausing the bot', 'conversations', () => true],
    ['moving on', 'ai_turn_jobs', (v) => v.phase === 'effects'],
  ])(
    'still calls a person when %s fails the first time',
    async (_name, table, matches) => {
      h.decideLeadTurn.mockRejectedValue(outage);
      job().attempts = 4;
      failWrite(table, matches);
      await runDueLeadTurns();
      expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
      await runAfterCrash();
      expect(conversation().ai_autoreply_disabled).toBe(true);
      expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
      expect(job()).toMatchObject({ status: 'done', outcome: 'needs_human' });
    }
  );
});

describe('a message that comes in during a slow turn', () => {
  const start = Date.parse('2026-01-01T10:00:05.000Z');
  beforeEach(() => {
    vi.useFakeTimers({ now: start, toFake: ['Date'] });
    // The turn takes 50 seconds; the new message queues one of its own.
    h.decideLeadTurn.mockImplementationOnce(async () => {
      vi.setSystemTime(start + 50_000);
      db.tables.ai_turn_jobs.push({
        ...job(),
        id: 'next',
        status: 'queued',
        attempts: 0,
      });
      return decision();
    });
    return () => vi.useRealTimers();
  });

  it('is answered as soon as that turn ends', async () => {
    await expect(
      runDueLeadTurns({ conversationId: CONVERSATION })
    ).resolves.toBe(2);
  });

  it('is left for the next run once the time given is over', async () => {
    await expect(runDueLeadTurns({ budgetMs: 45_000 })).resolves.toBe(1);
    expect(db.tables.ai_turn_jobs[1].status).toBe('queued');
  });
});

describe('when the reply does not go out', () => {
  const failure = (kind: 'retry' | 'refused' | 'uncertain') =>
    new LeadSendError(
      kind,
      new MetaApiError('x', { httpStatus: 400, code: 131047 })
    );

  it('sends the same reply again, without asking the AI twice', async () => {
    h.sendLeadMessage.mockRejectedValueOnce(failure('retry'));
    await runDueLeadTurns();
    expect(job()).toMatchObject({
      status: 'queued',
      phase: 'send',
      last_error: 'meta_131047',
    });
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(2);
    expect(h.decideLeadTurn).toHaveBeenCalledTimes(1);
    expect(job().status).toBe('done');
  });

  it.each([
    ['refused', 'not delivered'],
    ['uncertain', 'may not have been delivered'],
  ] as const)(
    'hands a %s reply to a person, with its text',
    async (kind, note) => {
      h.sendLeadMessage.mockRejectedValue(failure(kind));
      await runDueLeadTurns();
      expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
      expect(conversation().ai_handoff_summary).toContain(note);
      expect(conversation().ai_handoff_summary).toContain('Hai già un sito?');
      expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps the outcome when only the closing message is lost', async () => {
    h.decideLeadTurn.mockResolvedValue(decision({ outcome: 'qualified' }));
    h.sendLeadMessage.mockRejectedValue(failure('refused'));
    await runDueLeadTurns();
    expect(conversation().ai_handoff_summary).toMatch(
      /not delivered.*Qualified lead.*Vuole un sito/
    );
    expect(h.applyLeadOutcome).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ outcome: 'qualified' })
    );
  });

  it('never resends what a dead process may have sent', async () => {
    queued({
      status: 'stalled',
      phase: 'send',
      messages: says('Ciao'),
      outcome: 'continue',
    });
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(conversation().ai_handoff_summary).toContain(
      'may not have been delivered'
    );
  });

  describe('and it had in fact been sent', () => {
    const recordReply = async () =>
      void db.rawInsert('messages', {
        conversation_id: CONVERSATION,
        sender_type: 'bot',
        content_text: 'Ciao',
        created_at: '2026-01-01T10:01:01.000Z',
      });
    const inSend = {
      status: 'stalled',
      phase: 'send',
      messages: says('Ciao'),
      outcome: 'continue',
    };

    it('carries on after a crash', async () => {
      queued(inSend);
      await recordReply();
      await runDueLeadTurns();
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
      expect(conversation().ai_autoreply_disabled).toBe(false);
      expect(job().status).toBe('done');
    });

    it('checks again when the check itself fails', async () => {
      queued(inSend);
      await recordReply();
      vi.spyOn(db, 'from').mockImplementationOnce(() => {
        throw new Error('connection reset');
      });
      await runDueLeadTurns();
      await runAfterCrash();
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
      expect(conversation().ai_autoreply_disabled).toBe(false);
      expect(job().status).toBe('done');
    });

    it('does not take the same words, sent earlier, for this reply', async () => {
      queued(inSend);
      db.rawInsert('messages', {
        conversation_id: CONVERSATION,
        sender_type: 'bot',
        content_text: 'Ciao',
        created_at: '2026-01-01T09:00:00.000Z',
      });
      await runDueLeadTurns();
      expect(conversation().ai_handoff_summary).toContain(
        'may not have been delivered'
      );
    });

    it('lets a person check when it cannot', async () => {
      queued(inSend);
      const from = db.from.bind(db);
      vi.spyOn(db, 'from').mockImplementation((table) => {
        if (table === 'messages') throw new Error('timeout');
        return from(table);
      });
      await runDueLeadTurns();
      for (let attempt = 2; attempt <= 5; attempt++) {
        expect(conversation().ai_autoreply_disabled).toBe(false);
        await runAfterCrash();
      }
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
      expect(conversation().ai_handoff_summary).toContain(
        'may not have been delivered'
      );
      expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
    });

    it.each<[LeadTurn['outcome'], (values: Row) => boolean]>([
      ['continue', (v) => v.status === 'done'],
      ['qualified', (v) => v.phase === 'effects'],
    ])(
      'does not send it twice when closing a %s turn fails',
      async (outcome, matches) => {
        h.decideLeadTurn.mockResolvedValue(
          decision({ outcome, messages: says('Ciao') })
        );
        h.sendLeadMessage.mockImplementation(recordReply);
        failWrite('ai_turn_jobs', matches);
        await runDueLeadTurns();
        await runAfterCrash();
        expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
        expect(job()).toMatchObject({ status: 'done', outcome });
      }
    );
  });

  const waiting = {
    phase: 'send',
    messages: says('Ciao'),
    outcome: 'continue',
    attempts: 1,
  };

  it('drops a waiting reply once a person has taken the chat', async () => {
    queued(waiting);
    conversation().assigned_agent_id = 'sara';
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(job().status).toBe('done');
  });

  it('drops a waiting reply once a person has written', async () => {
    queued(waiting);
    db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type: 'agent',
      content_text: 'Sono Sara',
      created_at: '2026-01-01T10:02:00.000Z',
    });
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(job().status).toBe('done');
  });
});

describe('several messages in a row', () => {
  const burst = says('bello!', 'e hai già un sito?', 'https://acme.it');
  const sent = () =>
    h.sendLeadMessage.mock.calls.map(([, args]) => args.message.text);
  const writes = (sender_type: string, content_text: string) =>
    db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type,
      content_type: 'text',
      content_text,
      created_at: '2026-01-01T10:01:01.000Z',
    });
  /** What happens while the agent "types" its second message. */
  const meanwhile = (happens: () => void) =>
    h.typingMs.mockImplementationOnce(() => {
      happens();
      return 0;
    });

  beforeEach(() => {
    h.decideLeadTurn.mockResolvedValue(decision({ messages: burst }));
    h.sendLeadMessage.mockImplementation(async (_db, { message }) => {
      writes('bot', message.text);
    });
  });

  it('go out one at a time, with the pause each one takes to write', async () => {
    const pauses: unknown[] = [];
    h.typingMs.mockImplementation((next: LeadMessage) => {
      pauses.push([sent().length, next.text]);
      return 0;
    });
    await runDueLeadTurns();
    expect(sent()).toEqual(burst.map((m) => m.text));
    expect(pauses).toEqual([
      [1, burst[1].text],
      [2, burst[2].text],
    ]);
    expect(job()).toMatchObject({ status: 'done', messages: null });
  });

  it('show that there is more to come', async () => {
    db.tables.messages[0].message_id = 'wamid.1';
    await runDueLeadTurns();
    // While it thinks, then before the second and the third.
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledTimes(3);
  });

  it.each<[string, () => void]>([
    ['the lead writes', () => writes('customer', 'aspetta')],
    ['a person writes', () => writes('agent', 'Sono Sara')],
    [
      'a person takes the chat',
      () => (conversation().assigned_agent_id = 'sara'),
    ],
    [
      'the agent is paused',
      () => (conversation().ai_autoreply_disabled = true),
    ],
  ])('stop as soon as %s', async (_name, happens) => {
    meanwhile(happens);
    await runDueLeadTurns();
    expect(sent()).toEqual([burst[0].text]);
    expect(job().status).toBe('done');
  });

  it('stop at once for a STOP', async () => {
    meanwhile(optOut);
    await runDueLeadTurns();
    expect(sent()).toEqual([burst[0].text]);
    expect(job().status).toBe('cancelled');
  });

  it('get to the end when they are the last ones, whatever the lead writes', async () => {
    h.decideLeadTurn.mockResolvedValue(
      decision({ outcome: 'qualified', messages: burst })
    );
    meanwhile(() => writes('customer', 'ok grazie'));
    await runDueLeadTurns();
    expect(sent()).toHaveLength(3);
    expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
  });

  it('carry on from the first missing one after a crash', async () => {
    failWrite('ai_turn_jobs', (v) => v.sent === 1);
    await runDueLeadTurns();
    expect(sent()).toEqual([burst[0].text]);
    await runAfterCrash();
    expect(sent()).toEqual(burst.map((m) => m.text));
    expect(h.decideLeadTurn).toHaveBeenCalledTimes(1);
    expect(job().status).toBe('done');
  });

  it('try again only the one that did not go out', async () => {
    const outage = new LeadSendError('retry', new Error('Meta is down'));
    h.sendLeadMessage
      .mockImplementationOnce(async () => void writes('bot', burst[0].text))
      .mockRejectedValueOnce(outage);
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'queued', phase: 'send', sent: 1 });
    await runLater();
    expect(sent()).toEqual([0, 1, 1, 2].map((i) => burst[i].text));
    expect(job().status).toBe('done');
  });

  it('leave a person with what is missing, and only that', async () => {
    h.sendLeadMessage
      .mockImplementationOnce(async () => void writes('bot', burst[0].text))
      .mockRejectedValueOnce(new LeadSendError('refused'));
    await runDueLeadTurns();
    const note = conversation().ai_handoff_summary;
    expect(note).toContain(`${burst[1].text} ${burst[2].text}`);
    expect(note).not.toContain(burst[0].text);
    expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
  });
});

describe('writing first to a lead who went quiet', () => {
  const nudge = says('ho ripensato al tuo bar', 'https://acme.it/bar');
  const sent = () =>
    h.sendLeadMessage.mock.calls.map(([, args]) => args.message.text);
  const theyWrite = () =>
    db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'eccomi',
      error_code: null,
    });

  beforeEach(() => {
    // Two in the afternoon in Rome, three hours after the last answer.
    vi.useFakeTimers({
      now: Date.parse('2026-01-01T13:00:00.000Z'),
      toFake: ['Date'],
    });
    Object.assign(conversation(), {
      last_inbound_at: '2026-01-01T09:59:00.000Z',
      last_message_at: '2026-01-01T10:00:00.000Z',
    });
    db.rawInsert('ai_lead_states', {
      conversation_id: CONVERSATION,
      answered_inbound: 1,
      nudges: 1,
    });
    queued({ phase: 'nudge', created_at: '2026-01-01T12:59:59.000Z' });
    h.decideNudge.mockResolvedValue(nudge);
    // It answers nobody: nothing to count, or to conclude.
    db.functions.commit_ai_lead_turn = () => {
      throw new Error('not a reply');
    };
    return () => vi.useRealTimers();
  });

  it('sends what the agent thought of, and the chat goes on as before', async () => {
    const before = { ...conversation() };
    await runDueLeadTurns();
    expect(h.decideNudge).toHaveBeenCalledWith(
      expect.objectContaining({ config, repliesSent: 0 }),
      { hours: 3, nth: 1 }
    );
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(sent()).toEqual(nudge.map((m) => m.text));
    expect(conversation()).toEqual(before);
    expect(job()).toMatchObject({ status: 'done', messages: null });
  });

  it('neither uses up the replies per minute nor waits for them', async () => {
    h.checkRateLimit.mockReturnValue({ success: false });
    await runDueLeadTurns();
    expect(sent()).toEqual(nudge.map((m) => m.text));
    expect(h.checkRateLimit).not.toHaveBeenCalled();
  });

  it('may find it better to say nothing, and does not pretend to type', async () => {
    db.tables.messages[0].message_id = 'wamid.1';
    h.decideNudge.mockResolvedValue([]);
    await runDueLeadTurns();
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(job().status).toBe('done');
  });

  it.each<[string, () => void]>([
    ['they have just written', theyWrite],
    [
      'they have just heard from us',
      () => (conversation().last_message_at = '2026-01-01T13:00:00.000Z'),
    ],
    [
      'it is too late in the day',
      () => (db.tables.accounts[0].send_to = '13:00:00'),
    ],
    ['they wrote STOP', optOut],
    [
      'a person has the chat',
      () => (conversation().assigned_agent_id = 'sara'),
    ],
  ])('does not even think about it when %s', async (_name, arrange) => {
    arrange();
    await runDueLeadTurns();
    expect(h.decideNudge).not.toHaveBeenCalled();
    expect(job().status).toMatch(/done|cancelled/);
  });

  it.each<[string, () => void]>([
    ['the lead writes', theyWrite],
    ['the day is over', () => (db.tables.accounts[0].send_to = '13:00:00')],
    [
      'a person takes the chat',
      () => (conversation().assigned_agent_id = 'sara'),
    ],
  ])('stops as soon as %s', async (_name, happens) => {
    h.decideNudge.mockImplementation(async () => {
      happens();
      return nudge;
    });
    await runDueLeadTurns();
    expect(sent()).toEqual([]);
    expect(job().status).toBe('done');

    queued({ phase: 'send', messages: nudge });
    Object.assign(conversation(), { assigned_agent_id: null });
    db.tables.accounts[0].send_to = '21:00:00';
    db.tables.ai_lead_states[0].answered_inbound = db.tables.messages.length;
    h.typingMs.mockImplementationOnce(() => {
      happens();
      return 0;
    });
    await runDueLeadTurns();
    expect(sent()).toEqual([nudge[0].text]);
    expect(job().status).toBe('done');
  });

  it('is tried again after an outage, unless it got late', async () => {
    h.sendLeadMessage.mockRejectedValue(new LeadSendError('retry'));
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'queued', phase: 'send' });
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(2);
    db.tables.accounts[0].send_to = '13:00:00';
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(2);
    expect(h.decideNudge).toHaveBeenCalledTimes(1);
    expect(job().status).toBe('done');
  });

  it.each<[string, () => void]>([
    [
      'the AI is down',
      () => {
        h.decideNudge.mockRejectedValue(new AiError('giù'));
        job().attempts = 4;
      },
    ],
    [
      'WhatsApp refuses it',
      () => h.sendLeadMessage.mockRejectedValue(new LeadSendError('refused')),
    ],
    [
      'nobody knows if it left',
      () => queued({ phase: 'send', status: 'stalled', messages: nudge }),
    ],
  ])('bothers nobody when %s', async (_name, arrange) => {
    const before = { ...conversation() };
    arrange();
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'failed', messages: null });
    expect(conversation()).toEqual(before);
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
  });
});

describe('writing first to a lead who missed the call', () => {
  const template = {
    template: 'missed_call',
    language: 'it',
    variables: { '1': '{{ contact.first_name }}' },
  };
  const state = () => db.tables.ai_lead_states[0];
  const note = () => conversation().ai_handoff_summary;

  beforeEach(() => {
    // Two in the afternoon in Rome, two hours after the call.
    vi.useFakeTimers({
      now: Date.parse('2026-01-01T13:00:00.000Z'),
      toFake: ['Date'],
    });
    Object.assign(conversation(), {
      account_id: ACCOUNT,
      last_inbound_at: '2026-01-01T09:59:00.000Z',
      last_message_at: '2026-01-01T09:59:00.000Z',
    });
    db.rawInsert('contacts', {
      id: 'ct',
      account_id: ACCOUNT,
      name: 'MARCO ROSSI',
      phone: '39333',
    });
    db.rawInsert('appointments', {
      contact_id: 'ct',
      starts_at: '2026-01-01T11:00:00.000Z',
      status: 'no_show',
    });
    db.rawInsert('message_templates', {
      user_id: 'owner',
      account_id: ACCOUNT,
      name: 'missed_call',
      language: 'it',
      body_text: 'Ciao {{1}}, ci riproviamo?',
    });
    // As `mark_call_missed` leaves it, with one message less.
    db.rawInsert('ai_lead_states', {
      conversation_id: CONVERSATION,
      answered_inbound: 0,
      outcome: 'missed_call',
      profile: { need: 'un sito' },
      summary: 'Marco vuole un sito.',
    });
    queued({ created_at: '2026-01-01T12:59:59.000Z' });
    const commit = db.functions.commit_ai_lead_turn;
    db.functions.commit_ai_lead_turn = (args) => {
      db.tables.ai_lead_states = [];
      return commit(args);
    };
    return () => vi.useRealTimers();
  });

  /** They last wrote the day before. */
  function takesTemplate(missedCallTemplate: typeof template | null) {
    conversation().last_inbound_at = '2025-12-31T10:00:00.000Z';
    const leadAgent = { ...config.leadAgent!, missedCallTemplate };
    h.loadAiConfig.mockResolvedValue({ ...config, leadAgent });
  }

  it('lets the agent find the words, and is done with the call', async () => {
    db.tables.messages[0].message_id = 'wamid.1';
    await runDueLeadTurns();
    expect(h.decideLeadTurn.mock.calls[0][0]).toMatchObject({
      profile: { need: 'un sito' },
      missedCall: 'giovedì 1 gennaio 2026 alle ore 12:00',
      initiative: { why: 'missed_call', wroteSince: false },
    });
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
    // Nobody is waiting for it to write.
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ outcome: 'continue', answered_inbound: 1 });
    expect(job().status).toBe('done');
  });

  it('knows if they wrote after the call, and nobody answered yet', async () => {
    conversation().last_inbound_at = '2026-01-01T11:20:00.000Z';
    await runDueLeadTurns();
    expect(h.decideLeadTurn.mock.calls[0][0].initiative).toEqual({
      why: 'missed_call',
      wroteSince: true,
    });
  });

  it('is an answer like any other if they write before it leaves', async () => {
    db.rawInsert('messages', {
      conversation_id: CONVERSATION,
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'scusate, imprevisto!',
      error_code: null,
    });
    await runDueLeadTurns();
    const input = h.decideLeadTurn.mock.calls[0][0];
    expect(input.initiative).toBeUndefined();
    expect(input.missedCall).toContain('1 gennaio 2026');
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  it('waits for the morning, without using up an attempt', async () => {
    db.tables.accounts[0].send_to = '13:00:00';
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(job()).toMatchObject({
      status: 'queued',
      attempts: 0,
      last_error: 'not_yet',
      run_at: '2026-01-02T07:30:00.000Z',
    });
  });

  it('has nothing to say to who has another call by now', async () => {
    db.rawInsert('appointments', {
      contact_id: 'ct',
      starts_at: '2026-01-02T11:00:00.000Z',
      status: 'booked',
    });
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(job().status).toBe('done');
  });

  it('sends the template after a day, and asks the AI nothing', async () => {
    takesTemplate(template);
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(
      h.sendLeadMessage.mock.calls.map(([, { message }]) => message)
    ).toEqual([
      {
        text: 'Ciao Marco, ci riproviamo?',
        template: { ...template, variables: { '1': 'Marco' } },
      },
    ]);
    expect(state()).toMatchObject({ outcome: 'continue', answered_inbound: 1 });
    expect(job().status).toBe('done');
  });

  it('counts it among the templates of the day', async () => {
    takesTemplate(template);
    db.tables.accounts[0].daily_template_cap = 1;
    db.rawInsert('messages', {
      sender_type: 'bot',
      content_type: 'template',
      conversations: { account_id: ACCOUNT },
    });
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(job()).toMatchObject({
      status: 'queued',
      attempts: 0,
      run_at: '2026-01-02T07:30:00.000Z',
    });
  });

  it.each<[string, () => void]>([
    ['the template is gone', () => takesTemplate(null)],
    [
      'the AI is down',
      () => {
        h.decideLeadTurn.mockRejectedValue(new AiError('giù'));
        job().attempts = 4;
      },
    ],
  ])(
    'leaves it to a person when %s, and says what for',
    async (_name, arrange) => {
      arrange();
      await runDueLeadTurns();
      expect(h.sendLeadMessage).not.toHaveBeenCalled();
      expect(conversation().ai_autoreply_disabled).toBe(true);
      expect(note()).toMatch(/the call they missed.*Marco vuole un sito\./);
      expect(state().outcome).toBe('needs_human');
      expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
    }
  );
});

describe('when the outcome cannot be recorded', () => {
  beforeEach(() => {
    h.decideLeadTurn.mockResolvedValue(decision({ outcome: 'qualified' }));
  });

  it('retries that alone, and alerts once', async () => {
    h.applyLeadOutcome.mockRejectedValueOnce(new Error('db'));
    await runDueLeadTurns();
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
    await runLater();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
    expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
    expect(job().status).toBe('done');
  });

  it('alerts anyway when it never works', async () => {
    h.applyLeadOutcome.mockRejectedValue(new Error('db'));
    for (let attempt = 1; attempt <= 5; attempt++) await runLater();
    expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'failed', last_error: 'internal' });
  });

  it('tries the alert again too, but not forever', async () => {
    h.notifyLeadOutcome.mockRejectedValue(new Error('db'));
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'queued', phase: 'effects' });
    for (let attempt = 2; attempt <= 5; attempt++) await runLater();
    expect(h.notifyLeadOutcome).toHaveBeenCalledTimes(5);
    expect(job()).toMatchObject({ status: 'failed', last_error: 'internal' });
  });
});

it('leaves the job to be claimed again when the database itself fails', async () => {
  h.loadAiConfig.mockRejectedValue(new Error('db'));
  vi.spyOn(db, 'from').mockImplementation(() => {
    throw new Error('db');
  });
  await expect(runDueLeadTurns()).resolves.toBe(1);
  expect(job().status).toBe('running');
});

describe('a lead who asks us to stop', () => {
  it('is not answered', async () => {
    optOut();
    await runDueLeadTurns();
    expect(h.decideLeadTurn).not.toHaveBeenCalled();
    expect(job().status).toBe('cancelled');
  });

  it('does not get the reply that was being written', async () => {
    h.decideLeadTurn.mockImplementation(async () => {
      optOut();
      return decision({ outcome: 'qualified' });
    });
    await runDueLeadTurns();
    expect(h.sendLeadMessage).not.toHaveBeenCalled();
    expect(h.applyLeadOutcome).not.toHaveBeenCalled();
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
    expect(job()).toMatchObject({ status: 'cancelled', messages: null });
  });

  it('is left alone when the STOP lands in the middle of sending', async () => {
    h.sendLeadMessage.mockRejectedValue(new OptedOutError());
    await runDueLeadTurns();
    expect(job()).toMatchObject({ status: 'cancelled', last_error: null });
    expect(conversation().ai_autoreply_disabled).toBe(false);
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
  });

  it('is not passed on to a colleague afterwards', async () => {
    h.decideLeadTurn.mockResolvedValue(decision({ outcome: 'qualified' }));
    h.sendLeadMessage.mockImplementation(async () => optOut());
    await runDueLeadTurns();
    expect(h.sendLeadMessage).toHaveBeenCalledTimes(1);
    expect(h.applyLeadOutcome).not.toHaveBeenCalled();
    expect(h.notifyLeadOutcome).not.toHaveBeenCalled();
    expect(job().status).toBe('cancelled');
  });

  it('still gets the goodbye of the turn that understood it', async () => {
    // As the trigger on ai_lead_states does, inside the commit.
    const commit = db.functions.commit_ai_lead_turn;
    db.functions.commit_ai_lead_turn = (args) => {
      optOut();
      return commit(args);
    };
    h.decideLeadTurn.mockResolvedValue(
      decision({
        outcome: 'opted_out',
        messages: says('Va bene, buona giornata.'),
      })
    );
    await runDueLeadTurns();
    expect(h.sendLeadMessage).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        message: { text: 'Va bene, buona giornata.' },
        goodbye: true,
      })
    );
    expect(h.applyLeadOutcome).toHaveBeenCalledTimes(1);
    expect(job()).toMatchObject({ status: 'done', phase: 'effects' });
  });
});

describe('a chat given back to the agent', () => {
  it.each([
    ['a turn went over', 1, 0],
    ['is still waiting', 0, 0],
  ])('answers what %s', async (_name, before, after) => {
    db.tables.ai_lead_states = [
      { conversation_id: CONVERSATION, answered_inbound: before },
    ];
    await reopenLastMessage(db as never, CONVERSATION);
    expect(db.tables.ai_lead_states[0].answered_inbound).toBe(after);
  });
});

describe('messages left without a turn', () => {
  it('are queued by the database, and the log says how many', async () => {
    db.functions.enqueue_lost_ai_turns = vi
      .fn()
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(2);
    await queueLostTurns(db as never);
    expect(console.warn).not.toHaveBeenCalled();
    await queueLostTurns(db as never);
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), 2);
  });

  it('are not passed over in silence', async () => {
    vi.spyOn(db, 'rpc').mockResolvedValue({ data: null, error: new Error() });
    await expect(queueLostTurns(db as never)).rejects.toThrow();
  });
});
