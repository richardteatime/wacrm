import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Public GET/POST tests for the native Meta Lead Ads webhook. Graph and
// the database are mocked: fetch is stubbed per lead id, and the
// service-role Supabase client is an in-memory store that enforces the
// same UNIQUE keys as the real schema, so assertions observe database
// effects rather than mock call counts.

type Row = Record<string, unknown>;

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const APP_SECRET = 'test-leadgen-app-secret';
const VERIFY_TOKEN = 'synthetic-verify-token-0123456789';
const PAGE_TOKEN = 'synthetic-page-access-token-abcdef';

const UNIQUE_KEYS: Record<string, string[]> = {
  contacts: ['account_id', 'phone_normalized'],
  contact_tags: ['contact_id', 'tag_id'],
  lead_intakes: ['account_id', 'external_id'],
};

class FakeDb {
  tables: Record<string, Row[]> = {
    accounts: [{ id: ACCOUNT_ID, owner_user_id: OWNER_ID }],
    whatsapp_config: [],
    contacts: [],
    tags: [],
    contact_tags: [],
    lead_intakes: [],
    deals: [],
    messages: [],
    meta_lead_ads_configs: [],
  };
  insertAttempts: string[] = [];

  from(table: string) {
    if (!(table in this.tables)) throw new Error(`unexpected table ${table}`);
    return new FakeQuery(this, table);
  }

  counts() {
    return Object.fromEntries(Object.entries(this.tables).map(([k, v]) => [k, v.length]));
  }

  rawInsert(table: string, row: Row): Row {
    const full: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...row };
    if (table === 'contacts') {
      full.phone_normalized = String(full.phone ?? '').replace(/\D/g, '');
    }
    this.tables[table].push(full);
    return full;
  }
}

function matchesIlike(value: unknown, pattern: string): boolean {
  const inner = pattern.replace(/^"|"$/g, '');
  const re = new RegExp(
    '^' +
      inner
        .split('')
        .map((c) => (c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$',
    'i'
  );
  return typeof value === 'string' && re.test(value);
}

class FakeQuery implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: ((r: Row) => boolean)[] = [];
  private insertRows: Row[] | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private rangeFrom = 0;
  private rangeTo = Number.POSITIVE_INFINITY;

  constructor(
    private db: FakeDb,
    private table: string
  ) {}

  select() {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((r) => r[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((r) => values.includes(r[column]));
    return this;
  }
  ilikeAnyOf(column: string, patterns: string[]) {
    this.filters.push((r) => patterns.some((p) => matchesIlike(r[column], p)));
    return this;
  }
  order() {
    return this;
  }
  limit() {
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.insertRows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  maybeSingle() {
    this.mode = 'maybe';
    return this.exec();
  }
  single() {
    this.mode = 'single';
    return this.exec();
  }
  then<T1 = { data: unknown; error: unknown }, T2 = never>(
    onfulfilled?: ((value: { data: unknown; error: unknown }) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): PromiseLike<T1 | T2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  private async exec(): Promise<{ data: unknown; error: unknown }> {
    if (this.insertRows) return this.execInsert(this.insertRows);
    const rows = this.db.tables[this.table]
      .filter((r) => this.filters.every((f) => f(r)))
      .slice(this.rangeFrom, this.rangeTo + 1);
    return this.shape(rows);
  }

  private execInsert(rows: Row[]) {
    this.db.insertAttempts.push(this.table);
    const keys = UNIQUE_KEYS[this.table];
    if (keys) {
      const existing = this.db.tables[this.table];
      for (const row of rows) {
        const candidate =
          this.table === 'contacts'
            ? { ...row, phone_normalized: String(row.phone ?? '').replace(/\D/g, '') }
            : row;
        if (existing.some((e) => keys.every((k) => e[k] === candidate[k]))) {
          return { data: null, error: { code: '23505', message: `duplicate key on ${this.table}` } };
        }
      }
    }
    const inserted = rows.map((r) => this.db.rawInsert(this.table, r));
    return this.shape(inserted);
  }

  private shape(rows: Row[]) {
    if (this.mode === 'many') return { data: rows, error: null };
    if (this.mode === 'single' && rows.length !== 1) {
      return { data: null, error: { code: 'PGRST116', message: 'not single' } };
    }
    return { data: rows[0] ?? null, error: null };
  }
}

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  runAutomations: vi.fn(),
  sendWhatsApp: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => h.db.from(table) }),
}));
// Tripwires: lead intake only dispatches segment-tag automations and
// never calls the WhatsApp API directly.
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomations,
  resumeAwaitingReply: h.runAutomations,
}));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: h.sendWhatsApp,
  sendTextMessage: h.sendWhatsApp,
}));

import { GET, POST } from './route';

const URL_BASE = 'https://crm.test/api/meta/leadgen/webhook';

function sign(raw: string, secret = APP_SECRET) {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

function post(body: unknown, opts: { signature?: string | null } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const signature = opts.signature === undefined ? sign(raw) : opts.signature;
  if (signature !== null) headers['x-hub-signature-256'] = signature;
  return POST(new Request(URL_BASE, { method: 'POST', headers, body: raw }));
}

function verify(params: Record<string, string>) {
  const qs = new URLSearchParams(params).toString();
  return GET(new Request(`${URL_BASE}?${qs}`));
}

function leadgenChange(leadgenId: string, extra: Row = {}) {
  return {
    field: 'leadgen',
    value: {
      leadgen_id: leadgenId,
      page_id: 'page-1',
      form_id: 'synthetic-form-ecommerce',
      ad_id: 'ad-from-change',
      adgroup_id: 'adset-from-change',
      created_time: 1768471200,
      ...extra,
    },
  };
}

function event(changes: unknown[]) {
  return { object: 'page', entry: [{ id: 'page-1', time: 1768471200, changes }] };
}

function graphLead(id: string, overrides: Row = {}): Row {
  return {
    id,
    created_time: '2026-01-15T10:00:00+0000',
    form_id: 'synthetic-form-ecommerce',
    ad_id: 'ad-1',
    ad_name: 'Synthetic Ad',
    adset_id: 'as-1',
    adset_name: 'Synthetic Adset',
    campaign_id: 'cmp-1',
    campaign_name: 'Synthetic Campaign',
    platform: 'fb',
    is_organic: false,
    field_data: [
      { name: 'full_name', values: ['Mario Finto'] },
      { name: 'phone_number', values: ['333 123 4567'] },
      { name: 'email', values: ['mario@example.test'] },
      { name: 'obiettivo', values: ['primo_negozio'] },
    ],
    ...overrides,
  };
}

type GraphReply = Row | { status: number; body: unknown } | 'hang' | Error;
let graph: Record<string, GraphReply>;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function graphCalls(): string[] {
  return fetchSpy.mock.calls.map((call: unknown[]) => String(call[0]));
}

beforeEach(() => {
  h.db = new FakeDb();
  graph = {};
  vi.stubEnv('META_APP_SECRET', APP_SECRET);
  vi.stubEnv('META_LEAD_VERIFY_TOKEN', VERIFY_TOKEN);
  vi.stubEnv('META_PAGE_ACCESS_TOKEN', PAGE_TOKEN);
  vi.stubEnv('META_API_VERSION', 'v22.0');
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const id = url.pathname.split('/').pop() ?? '';
      const reply = graph[id];
      if (reply === undefined) throw new Error('unexpected fetch');
      if (reply === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        });
      }
      if (reply instanceof Error) throw reply;
      if ('status' in reply && 'body' in reply) {
        return Response.json(reply.body, { status: reply.status as number });
      }
      return Response.json(reply);
    });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const zero = { lead_intakes: 0, contacts: 0, tags: 0, contact_tags: 0, deals: 0, messages: 0 };

function loggedText(): string {
  const spies = [console.error, console.warn] as unknown as ReturnType<typeof vi.fn>[];
  return JSON.stringify(spies.flatMap((s) => s.mock.calls));
}

function expectNoSecretsLogged() {
  const text = loggedText();
  for (const secret of [PAGE_TOKEN, VERIFY_TOKEN, APP_SECRET, 'sha256=', 'Mario', '333 123']) {
    expect(text).not.toContain(secret);
  }
}

describe('GET /api/meta/leadgen/webhook — hub verification', () => {
  it('echoes the challenge as plain text when the verify token matches', async () => {
    const res = await verify({
      'hub.mode': 'subscribe',
      'hub.verify_token': VERIFY_TOKEN,
      'hub.challenge': '1158201444',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await res.text()).toBe('1158201444');
  });

  it('rejects a wrong verify token with 403', async () => {
    const res = await verify({
      'hub.mode': 'subscribe',
      'hub.verify_token': `${VERIFY_TOKEN}x`,
      'hub.challenge': '1158201444',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: 'forbidden' });
  });

  it.each<[string, Record<string, string>]>([
    ['mode missing', { 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1' }],
    ['wrong mode', { 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1' }],
    ['challenge missing', { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN }],
    ['challenge with markup', { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '<script>' }],
  ])('rejects verification with 400 when %s', async (_label, params) => {
    const res = await verify(params);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_verification' });
  });

  it.each<[string, string, string]>([
    ['verify token missing', 'META_LEAD_VERIFY_TOKEN', ''],
    ['verify token too short', 'META_LEAD_VERIFY_TOKEN', 'short'],
  ])('fails closed with 503 when %s', async (_label, name, value) => {
    vi.stubEnv(name, value);
    const res = await verify({
      'hub.mode': 'subscribe',
      'hub.verify_token': value,
      'hub.challenge': '1',
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'webhook_not_configured' });
  });
});

describe('POST /api/meta/leadgen/webhook — leadgen events', () => {
  it('retrieves the lead from Graph, merges change metadata, and ingests it once', async () => {
    graph['1001'] = graphLead('1001', { ad_id: undefined, adset_id: undefined, form_id: undefined });
    const body = event([leadgenChange('1001')]);

    const res = await post(body);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      received: 1,
      ingested: 1,
      duplicates: 0,
      rejected: 0,
      ignored: 0,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [input, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const url = new URL(input);
    expect(`${url.origin}${url.pathname}`).toBe('https://graph.facebook.com/v22.0/1001');
    expect(url.searchParams.get('access_token')).toBeNull();
    expect(url.searchParams.get('fields')?.split(',')).toEqual(
      expect.arrayContaining([
        'id',
        'created_time',
        'field_data',
        'form_id',
        'ad_id',
        'adset_id',
        'campaign_id',
        'campaign_name',
      ])
    );
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${PAGE_TOKEN}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const intake = h.db.tables.lead_intakes[0];
    const contact = h.db.tables.contacts[0];
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 1,
      contacts: 1,
      tags: 2,
      contact_tags: 2,
      deals: 0,
      messages: 0,
    });
    expect(contact).toMatchObject({
      account_id: ACCOUNT_ID,
      phone: '393331234567',
      name: 'Mario Finto',
      email: 'mario@example.test',
    });
    expect(intake).toMatchObject({
      account_id: ACCOUNT_ID,
      contact_id: contact.id,
      external_id: '1001',
      external_id_kind: 'meta_lead_id',
      form_id: 'synthetic-form-ecommerce',
      page_id: 'page-1',
      ad_id: 'ad-from-change',
      adset_id: 'adset-from-change',
      campaign_id: 'cmp-1',
      campaign_name: 'Synthetic Campaign',
      adset_name: 'Synthetic Adset',
      ad_name: 'Synthetic Ad',
      platform: 'fb',
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
      lead_created_at: '2026-01-15T10:00:00.000Z',
      answers: {
        full_name: 'Mario Finto',
        phone_number: '333 123 4567',
        email: 'mario@example.test',
        obiettivo: 'primo_negozio',
      },
    });
    expect(JSON.stringify(intake.raw_payload)).not.toContain(PAGE_TOKEN);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    expect(h.runAutomations.mock.calls[0][0].triggerType).toBe('tag_added');
    expect(h.sendWhatsApp).not.toHaveBeenCalled();
    expectNoSecretsLogged();
  });

  it('prefers Graph metadata and falls back to the change created_time', async () => {
    graph['1002'] = graphLead('1002', {
      created_time: undefined,
      form_id: 'synthetic-form-sito',
    });

    const res = await post(event([leadgenChange('1002', { form_id: 'synthetic-form-ecommerce' })]));

    expect(res.status).toBe(200);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({
      form_id: 'synthetic-form-sito',
      ad_id: 'ad-1',
      adset_id: 'as-1',
      segment: 'sito',
      lead_created_at: '2026-01-15T10:00:00.000Z',
    });
  });

  it('ignores non-leadgen changes without calling Graph or writing', async () => {
    const res = await post(event([{ field: 'feed', value: { item: 'status' } }]));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      received: 0,
      ingested: 0,
      duplicates: 0,
      rejected: 0,
      ignored: 1,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('retrieves a leadgen id repeated in one delivery only once', async () => {
    graph['1003'] = graphLead('1003');

    const res = await post(event([leadgenChange('1003'), leadgenChange('1003')]));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 1, ingested: 1 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(h.db.tables.lead_intakes).toHaveLength(1);
  });

  it('acknowledges a lead with no usable phone or email as rejected without writing', async () => {
    graph['1004'] = graphLead('1004', {
      field_data: [{ name: 'full_name', values: ['Nessun Contatto'] }],
    });

    const res = await post(event([leadgenChange('1004')]));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 1, ingested: 0, rejected: 1 });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it.each([
    ['malformed JSON', '{not json'],
    ['a JSON array', '[1]'],
    ['a non-page object', { object: 'whatsapp_business_account', entry: [] }],
    ['entry not an array', { object: 'page', entry: {} }],
    ['changes not an array', { object: 'page', entry: [{ id: 'p', changes: 'x' }] }],
    ['leadgen change without leadgen_id', event([{ field: 'leadgen', value: { page_id: 'p' } }])],
    ['leadgen change with non-object value', event([{ field: 'leadgen', value: 'x' }])],
  ])('rejects %s with 400 and writes nothing', async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_body' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.counts()).toMatchObject(zero);
  });
});

describe('POST /api/meta/leadgen/webhook — signature and configuration', () => {
  const body = event([leadgenChange('2001')]);

  it.each<[string, string | null]>([
    ['missing', null],
    ['signed with another secret', sign(JSON.stringify(body), 'other-secret')],
    ['not sha256-prefixed', 'deadbeef'],
  ])('rejects a %s signature with 401 before parsing', async (_label, signature) => {
    graph['2001'] = graphLead('2001');
    const res = await post(body, { signature });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_signature' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('rejects a signature over different bytes than the raw body', async () => {
    const raw = JSON.stringify(body);
    const res = POST(
      new Request(URL_BASE, {
        method: 'POST',
        headers: { 'x-hub-signature-256': sign(raw) },
        body: JSON.stringify(body, null, 2),
      })
    );
    expect((await res).status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an oversized body with 413 before verifying or parsing', async () => {
    const raw = JSON.stringify({ ...body, padding: 'x'.repeat(300 * 1024) });
    const res = await post(raw);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: 'payload_too_large' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<[string, string, string]>([
    ['app secret missing', 'META_APP_SECRET', ''],
    ['page token missing', 'META_PAGE_ACCESS_TOKEN', ''],
    ['verify token missing', 'META_LEAD_VERIFY_TOKEN', ''],
    ['account id missing', 'LEAD_INTAKE_ACCOUNT_ID', ''],
    ['account id invalid', 'LEAD_INTAKE_ACCOUNT_ID', 'not-a-uuid'],
  ])('fails closed with 503 when %s', async (_label, name, value) => {
    vi.stubEnv(name, value);
    graph['2001'] = graphLead('2001');
    const res = await post(body);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'webhook_not_configured' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.counts()).toMatchObject(zero);
  });
});

describe('POST /api/meta/leadgen/webhook — Graph failures and retries', () => {
  it('returns a retryable 503 when Graph times out, writing nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    graph['3001'] = 'hang';

    const pending = post(event([leadgenChange('3001')]));
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await pending;

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'retry_later',
      received: 1,
      ingested: 0,
      duplicates: 0,
      rejected: 0,
      failed: 1,
      ignored: 0,
    });
    expect(h.db.counts()).toMatchObject(zero);
    expectNoSecretsLogged();
  });

  it.each<[string, GraphReply]>([
    ['an HTTP error', { status: 400, body: { error: { message: 'Invalid OAuth access token' } } }],
    ['a network error', new Error('socket hang up')],
    ['a lead id mismatch', graphLead('other-id')],
    ['a response without field_data', { id: '3002', created_time: '2026-01-15T10:00:00+0000' }],
  ])('returns a retryable 503 on %s', async (_label, reply) => {
    graph['3002'] = reply;
    const res = await post(event([leadgenChange('3002')]));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, error: 'retry_later', failed: 1 });
    expect(h.db.counts()).toMatchObject(zero);
    expectNoSecretsLogged();
  });

  it('keeps a duplicate webhook retry harmless with unchanged counts and no Graph call', async () => {
    graph['4001'] = graphLead('4001');
    const body = event([leadgenChange('4001')]);
    expect((await post(body)).status).toBe(200);
    const before = h.db.counts();
    const attemptsBefore = h.db.insertAttempts.length;
    fetchSpy.mockClear();

    const res = await post(body);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      received: 1,
      ingested: 0,
      duplicates: 1,
      rejected: 0,
      ignored: 0,
    });
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attemptsBefore);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ingests the good leads of a partial batch, asks for a retry, and completes on retry', async () => {
    graph['5001'] = graphLead('5001');
    graph['5002'] = { status: 500, body: { error: { message: 'temporary' } } };
    graph['5003'] = graphLead('5003', {
      field_data: [
        { name: 'full_name', values: ['Mario Finto'] },
        { name: 'phone_number', values: ['+39 333 1234567'] },
      ],
    });
    const body = {
      object: 'page',
      entry: [
        { id: 'page-1', changes: [leadgenChange('5001'), leadgenChange('5002')] },
        { id: 'page-1', changes: [leadgenChange('5003'), { field: 'feed', value: {} }] },
      ],
    };

    const first = await post(body);

    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({
      ok: false,
      error: 'retry_later',
      received: 3,
      ingested: 2,
      duplicates: 0,
      rejected: 0,
      failed: 1,
      ignored: 1,
    });
    // Same phone across two leads → one contact, two intakes.
    expect(h.db.counts()).toMatchObject({ lead_intakes: 2, contacts: 1, deals: 0, messages: 0 });
    expect(new Set(h.db.tables.lead_intakes.map((r) => r.contact_id)).size).toBe(1);

    graph['5002'] = graphLead('5002', {
      field_data: [{ name: 'phone_number', values: ['320 555 6666'] }],
    });
    fetchSpy.mockClear();

    const retry = await post(body);

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({
      ok: true,
      received: 3,
      ingested: 1,
      duplicates: 2,
      rejected: 0,
      ignored: 1,
    });
    expect(graphCalls().map((u) => new URL(u).pathname)).toEqual(['/v22.0/5002']);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 3, contacts: 2, deals: 0, messages: 0 });
    expect(h.runAutomations).toHaveBeenCalledTimes(2);
    expect(h.sendWhatsApp).not.toHaveBeenCalled();
    for (const url of graphCalls()) expect(url).not.toMatch(/messages/);
  });

  it('returns a retryable 503 when ingest fails, and the retry completes', async () => {
    graph['6001'] = graphLead('6001');
    const owners = h.db.tables.accounts;
    h.db.tables.accounts = [];

    const first = await post(event([leadgenChange('6001')]));
    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({ error: 'retry_later', failed: 1 });
    expect(h.db.tables.lead_intakes).toHaveLength(0);

    h.db.tables.accounts = owners;
    const retry = await post(event([leadgenChange('6001')]));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ ingested: 1 });
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expectNoSecretsLogged();
  });
});
