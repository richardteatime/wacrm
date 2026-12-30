import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { FakeConfigDb, type FakeUser } from '@/lib/meta-lead-ads/testing/fake-config-db';
import type { LeadAdsSubmission } from '@/lib/meta-lead-ads/types';

// Public route tests for the in-CRM Meta Lead Ads connector (T4D).
// The user-scoped client enforces RLS, admin writes, and column grants
// like migration 073; Graph is a stubbed fetch. Assertions read the
// stored rows and the full response text, never internals.

const ACCOUNT_A = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const ACCOUNT_B = '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e';
const APP_SECRET = 'synthetic-app-secret-0123456789';
const PAGE_TOKEN = 'synthetic-page-token-abcdefghijkl';
const VERIFY_TOKEN = 'synthetic-verify-token-0123456789';
const SECRETS = [APP_SECRET, PAGE_TOKEN, VERIFY_TOKEN];
const APP_ID = '1234567890';
const APP_TOKEN = `${APP_ID}|${APP_SECRET}`;
const CALLBACK_URL = 'https://crm.test/api/meta/leadgen/webhook';
const APP_SUBS = `/${APP_ID}/subscriptions`;

const admin: FakeUser = { id: 'user-admin', accountId: ACCOUNT_A, role: 'admin' };
const agent: FakeUser = { id: 'user-agent', accountId: ACCOUNT_A, role: 'agent' };
const viewer: FakeUser = { id: 'user-viewer', accountId: ACCOUNT_A, role: 'viewer' };
const adminB: FakeUser = { id: 'user-admin-b', accountId: ACCOUNT_B, role: 'admin' };

const h = vi.hoisted(() => ({
  db: null as unknown as FakeConfigDb,
  user: null as FakeUser | null,
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => h.db.client(h.user),
}));
vi.mock('@supabase/supabase-js', () => ({
  // Resolved per query: the app caches the service-role client.
  createClient: () => ({ from: (table: string) => h.db.service().from(table) }),
}));

import { GET as getConfig, POST as saveConfig } from './config/route';
import { GET as getForms } from './forms/route';
import { GET as getSubmissions } from './submissions/route';
import { GET as getAppSubscription } from './app-subscription/route';
import { POST as testConnection } from './test/route';

const BASE = 'https://crm.test/api/meta/lead-ads';

function save(body: unknown) {
  return saveConfig(
    new Request(`${BASE}/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
}

function runTest() {
  return testConnection(new Request(`${BASE}/test`, { method: 'POST' }));
}

const validInput = {
  app_id: '1234567890',
  page_id: '1122334455',
  app_secret: APP_SECRET,
  page_access_token: PAGE_TOKEN,
  verify_token: VERIFY_TOKEN,
};

function configs() {
  return h.db.tables.meta_lead_ads_configs;
}

function seedConfig(accountId = ACCOUNT_A, pageId = '1122334455') {
  configs().push({
    id: `cfg-${accountId}`,
    account_id: accountId,
    app_id: '1234567890',
    page_id: pageId,
    page_name: null,
    app_secret_encrypted: encrypt(APP_SECRET),
    page_access_token_encrypted: encrypt(PAGE_TOKEN),
    verify_token_encrypted: encrypt(VERIFY_TOKEN),
    created_at: '2026-01-15T10:00:00.000Z',
    updated_at: '2026-01-15T10:00:00.000Z',
  });
}

async function readText(res: Response) {
  const text = await res.text();
  return { text, json: JSON.parse(text) as Record<string, unknown> };
}

function expectNoSecrets(text: string) {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('_encrypted');
}

type GraphReply = Record<string, unknown> | { status: number; body: unknown };
let graph: Record<string, GraphReply>;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.db = new FakeConfigDb();
  h.user = admin;
  graph = {};
  vi.stubEnv('META_API_VERSION', 'v22.0');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v22\.0/, '');
    // `METHOD /path` replies win over method-agnostic `/path` replies.
    const reply = graph[`${init?.method ?? 'GET'} ${path}`] ?? graph[path];
    if (reply === undefined) throw new Error('unexpected fetch');
    if ('status' in reply && 'body' in reply) {
      return Response.json(reply.body, { status: reply.status as number });
    }
    return Response.json(reply);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function loggedText() {
  const spies = [console.error, console.warn] as unknown as ReturnType<typeof vi.fn>[];
  return JSON.stringify(spies.flatMap((s) => s.mock.calls));
}

describe('POST /api/meta/lead-ads/config — save', () => {
  it('rejects an unauthenticated caller with 401 and stores nothing', async () => {
    h.user = null;
    const res = await save(validInput);
    expect(res.status).toBe(401);
    expect(configs()).toHaveLength(0);
  });

  it.each([
    ['agent', agent],
    ['viewer', viewer],
  ])('rejects a non-admin (%s) with 403 and stores nothing', async (_label, user) => {
    h.user = user;
    const res = await save(validInput);
    expect(res.status).toBe(403);
    expect(configs()).toHaveLength(0);
    expect(h.db.userOps).not.toContain('meta_lead_ads_configs:insert');
  });

  it('encrypts every secret, stores it for the caller account, and returns metadata only', async () => {
    const res = await save(validInput);
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      config: {
        app_id: '1234567890',
        page_id: '1122334455',
        page_name: null,
        created_at: expect.any(String),
        updated_at: expect.any(String),
      },
    });
    expectNoSecrets(text);

    expect(configs()).toHaveLength(1);
    const row = configs()[0];
    expect(row.account_id).toBe(ACCOUNT_A);
    const stored = [row.app_secret_encrypted, row.page_access_token_encrypted, row.verify_token_encrypted];
    expect(JSON.stringify(row)).not.toContain(APP_SECRET);
    expect(JSON.stringify(row)).not.toContain(PAGE_TOKEN);
    expect(JSON.stringify(row)).not.toContain(VERIFY_TOKEN);
    expect(stored.map((v) => decrypt(String(v)))).toEqual([APP_SECRET, PAGE_TOKEN, VERIFY_TOKEN]);
    expectNoSecrets(loggedText());
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['non-numeric app id', { app_id: 'my-app' }, 'app_id'],
    ['non-numeric page id', { page_id: 'https://facebook.com/page' }, 'page_id'],
    ['missing app secret on first save', { app_secret: '' }, 'app_secret'],
    ['missing page token on first save', { page_access_token: '  ' }, 'page_access_token'],
    ['short verify token', { verify_token: 'short-token' }, 'verify_token'],
    ['token with whitespace', { page_access_token: 'abc def ghi' }, 'page_access_token'],
  ])('rejects a %s with 400 naming the field and stores nothing', async (_label, patch, field) => {
    const res = await save({ ...validInput, ...patch });
    const { text, json } = await readText(res);
    expect(res.status).toBe(400);
    expect(json).toEqual({ error: 'invalid_field', field });
    expectNoSecrets(text);
    expect(configs()).toHaveLength(0);
  });

  it('rejects a body that is not JSON with 400', async () => {
    const res = await saveConfig(new Request(`${BASE}/config`, { method: 'POST', body: '{' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_body' });
  });

  it('keeps stored secrets when an update leaves them blank', async () => {
    seedConfig();
    const before = { ...configs()[0] };
    const res = await save({
      app_id: '999888777',
      page_id: '1122334455',
      app_secret: '',
      page_access_token: '',
      verify_token: '',
    });
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect((json.config as Record<string, unknown>).app_id).toBe('999888777');
    expectNoSecrets(text);
    expect(configs()).toHaveLength(1);
    expect(configs()[0].app_secret_encrypted).toBe(before.app_secret_encrypted);
    expect(configs()[0].page_access_token_encrypted).toBe(before.page_access_token_encrypted);
    expect(configs()[0].verify_token_encrypted).toBe(before.verify_token_encrypted);
  });

  it('replaces a secret that an update provides', async () => {
    seedConfig();
    const res = await save({ ...validInput, app_secret: 'rotated-app-secret-xyz', page_access_token: '', verify_token: '' });
    expect(res.status).toBe(200);
    expect(decrypt(String(configs()[0].app_secret_encrypted))).toBe('rotated-app-secret-xyz');
    expect(decrypt(String(configs()[0].page_access_token_encrypted))).toBe(PAGE_TOKEN);
  });

  it('refuses a page already connected by another account with 409 and leaves it unchanged', async () => {
    seedConfig(ACCOUNT_B, '1122334455');
    const before = JSON.stringify(configs());
    const res = await save(validInput);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'page_already_connected' });
    expect(JSON.stringify(configs())).toBe(before);
  });
});

describe('GET /api/meta/lead-ads/config', () => {
  it('rejects an unauthenticated caller with 401', async () => {
    h.user = null;
    expect((await getConfig()).status).toBe(401);
  });

  it('shows a member the metadata, callback path, and no secrets', async () => {
    seedConfig();
    h.user = agent;
    const res = await getConfig();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      config: {
        app_id: '1234567890',
        page_id: '1122334455',
        page_name: null,
        created_at: '2026-01-15T10:00:00.000Z',
        updated_at: '2026-01-15T10:00:00.000Z',
      },
      callback_path: '/api/meta/leadgen/webhook',
      can_edit: false,
    });
    expectNoSecrets(text);
  });

  it('isolates tenants: another account sees no config', async () => {
    seedConfig(ACCOUNT_A);
    h.user = adminB;
    const res = await getConfig();
    expect(await res.json()).toEqual({
      config: null,
      callback_path: '/api/meta/leadgen/webhook',
      can_edit: true,
    });
  });
});

describe('GET /api/meta/lead-ads/app-subscription — read-only activation check', () => {
  it('rejects non-admin callers without a Graph call', async () => {
    seedConfig();
    h.user = agent;
    const res = await getAppSubscription();
    expect(res.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns only sanitized subscription fields with the app token in the Bearer header', async () => {
    seedConfig();
    graph[`/${APP_ID}`] = { id: APP_ID, name: 'Synthetic App', mode: 'development' };
    graph[APP_SUBS] = {
      data: [{
        object: 'page',
        callback_url: 'https://old.example/hook',
        active: true,
        fields: ['leadgen'],
        access_token: APP_SECRET,
      }],
    };
    const res = await getAppSubscription();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      ok: true,
      app: { id: APP_ID, name: 'Synthetic App', mode: 'development' },
      subscriptions: [{
        object: 'page',
        callback_url: 'https://old.example/hook',
        active: true,
        fields: ['leadgen'],
      }],
    });
    expectNoSecrets(text);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain(APP_SECRET);
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${APP_ID}|${APP_SECRET}`
    );
  });
});

describe('POST /api/meta/lead-ads/test — connection test', () => {
  it.each([
    ['unauthenticated', null, 401],
    ['agent', agent, 403],
    ['viewer', viewer, 403],
  ])('rejects an %s caller without calling Graph', async (_label, user, status) => {
    seedConfig();
    h.user = user;
    const res = await runTest();
    expect(res.status).toBe(status);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 404 not_configured without a saved config', async () => {
    const res = await runTest();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'not_configured' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  function activeAppSubscription(extra: Record<string, unknown> = {}) {
    return {
      object: 'page',
      callback_url: CALLBACK_URL,
      active: true,
      fields: [{ name: 'leadgen', version: 'v22.0' }],
      ...extra,
    };
  }

  function calls() {
    return (fetchSpy.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
      url,
      parsed: new URL(url),
      method: init.method,
      authorization: (init.headers as Record<string, string>).authorization,
    }));
  }

  it('reads the page with the stored token in the Bearer header and stores its name', async () => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [activeAppSubscription()] };
    const res = await runTest();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      ok: true,
      page: { id: '1122334455', name: 'Synthetic Page' },
      subscribed: true,
      app_webhook: true,
    });
    expectNoSecrets(text);
    expect(text).not.toContain(APP_TOKEN);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/v22.0/1122334455');
    expect(parsed.searchParams.get('fields')).toBe('id,name');
    expect(url).not.toContain(PAGE_TOKEN);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(configs()[0].page_name).toBe('Synthetic Page');
  });

  it('subscribes the page to the leadgen field with a Bearer POST', async () => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [activeAppSubscription()] };
    await runTest();
    const [url, init] = fetchSpy.mock.calls[1] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/v22.0/1122334455/subscribed_apps');
    expect(parsed.searchParams.get('subscribed_fields')).toBe('leadgen');
    expect([...parsed.searchParams.keys()]).toEqual(['subscribed_fields']);
    expect(init.method).toBe('POST');
    expect(url).not.toContain(PAGE_TOKEN);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
  });

  it('creates the missing app webhook subscription with the app token in the Bearer header only', async () => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [] };
    graph[`POST ${APP_SUBS}`] = { success: true };
    const res = await runTest();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      ok: true,
      page: { id: '1122334455', name: 'Synthetic Page' },
      subscribed: true,
      app_webhook: true,
    });
    expectNoSecrets(text);
    expect(text).not.toContain(APP_TOKEN);

    const all = calls();
    expect(all.map((c) => `${c.method} ${c.parsed.pathname}`)).toEqual([
      'GET /v22.0/1122334455',
      'POST /v22.0/1122334455/subscribed_apps',
      `GET /v22.0${APP_SUBS}`,
      `POST /v22.0${APP_SUBS}`,
    ]);
    const [, , list, create] = all;
    expect([...list.parsed.searchParams.keys()]).toEqual([]);
    expect(list.authorization).toBe(`Bearer ${APP_TOKEN}`);
    expect(create.authorization).toBe(`Bearer ${APP_TOKEN}`);
    expect(Object.fromEntries(create.parsed.searchParams)).toEqual({
      object: 'page',
      fields: 'leadgen',
      callback_url: CALLBACK_URL,
      verify_token: VERIFY_TOKEN,
    });
    for (const c of [list, create]) {
      expect(c.url).not.toContain(APP_SECRET);
      expect(c.url).not.toContain(PAGE_TOKEN);
    }
    expect(list.url).not.toContain(VERIFY_TOKEN);
    expectNoSecrets(loggedText());
    expect(loggedText()).not.toContain(APP_TOKEN);
  });

  it.each<[string, Record<string, unknown>]>([
    ['another callback', { callback_url: 'https://old.example/api/meta/leadgen/webhook' }],
    ['an inactive subscription', { active: false }],
    ['no leadgen field', { fields: [{ name: 'feed', version: 'v22.0' }] }],
    ['another object', { object: 'user' }],
  ])('creates the app webhook subscription when the existing one has %s', async (_label, patch) => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [activeAppSubscription(patch)] };
    graph[`POST ${APP_SUBS}`] = { success: true };
    const res = await runTest();
    expect(res.status).toBe(200);
    expect((await res.json()).app_webhook).toBe(true);
    const create = calls()[3];
    expect(`${create.method} ${create.parsed.pathname}`).toBe(`POST /v22.0${APP_SUBS}`);
    expect(create.parsed.searchParams.get('callback_url')).toBe(CALLBACK_URL);
  });

  it('accepts an already-correct active app subscription without a POST', async () => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = {
      data: [
        activeAppSubscription({ object: 'user', callback_url: 'https://other.example/hook' }),
        activeAppSubscription({ fields: [{ name: 'feed' }, { name: 'leadgen', version: 'v22.0' }] }),
      ],
    };
    const res = await runTest();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      page: { id: '1122334455', name: 'Synthetic Page' },
      subscribed: true,
      app_webhook: true,
    });
    expect(calls().map((c) => `${c.method} ${c.parsed.pathname}`)).toEqual([
      'GET /v22.0/1122334455',
      'POST /v22.0/1122334455/subscribed_apps',
      `GET /v22.0${APP_SUBS}`,
    ]);
    expect(calls()[2].authorization).toBe(`Bearer ${APP_TOKEN}`);
  });

  it('derives the callback origin from the request URL', async () => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [activeAppSubscription()] };
    graph[`POST ${APP_SUBS}`] = { success: true };
    const res = await testConnection(
      new Request('https://crm.other.test/api/meta/lead-ads/test', { method: 'POST' })
    );
    expect(res.status).toBe(200);
    expect(calls()[3].parsed.searchParams.get('callback_url')).toBe(
      'https://crm.other.test/api/meta/leadgen/webhook'
    );
  });

  it('prefers NEXT_PUBLIC_SITE_URL over the request origin behind a proxy', async () => {
    seedConfig();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://wacrm-test.app.easlydev.online/');
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    graph[`GET ${APP_SUBS}`] = { data: [] };
    graph[`POST ${APP_SUBS}`] = { success: true };
    const res = await testConnection(
      new Request('http://localhost:3000/api/meta/lead-ads/test', { method: 'POST' })
    );
    expect(res.status).toBe(200);
    expect(calls()[3].parsed.searchParams.get('callback_url')).toBe(
      'https://wacrm-test.app.easlydev.online/api/meta/leadgen/webhook'
    );
  });

  it.each<[string, GraphReply | null, GraphReply | null, string]>([
    ['Meta refuses the subscription list', { status: 403, body: { error: { message: `no ${APP_TOKEN}` } } }, null, 'graph_error'],
    ['the subscription list is malformed', { data: 'nope' }, null, 'graph_invalid'],
    ['Meta refuses the app subscription', { data: [] }, { status: 400, body: { error: { message: `bad ${VERIFY_TOKEN} ${APP_SECRET}` } } }, 'graph_error'],
    ['the app subscription answers without success', { data: [] }, { success: false }, 'graph_invalid'],
  ])('answers 502 with a category when %s', async (_label, list, create, error) => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = { success: true };
    if (list) graph[`GET ${APP_SUBS}`] = list;
    if (create) graph[`POST ${APP_SUBS}`] = create;
    const res = await runTest();
    const { text, json } = await readText(res);
    expect(res.status).toBe(502);
    expect(json).toEqual({ ok: false, error });
    expectNoSecrets(text);
    expect(text).not.toContain(APP_TOKEN);
    expectNoSecrets(loggedText());
    expect(loggedText()).not.toContain(APP_TOKEN);
    expect(calls().map((c) => `${c.method} ${c.parsed.pathname}`).slice(0, 2)).toEqual([
      'GET /v22.0/1122334455',
      'POST /v22.0/1122334455/subscribed_apps',
    ]);
  });

  it.each<[string, GraphReply, string]>([
    ['Meta refuses the subscription', { status: 403, body: { error: { message: `no ${PAGE_TOKEN}` } } }, 'graph_error'],
    ['Meta answers without success', { success: false }, 'graph_invalid'],
  ])('answers 502 with a category when %s', async (_label, reply, error) => {
    seedConfig();
    graph['/1122334455'] = { id: '1122334455', name: 'Synthetic Page' };
    graph['/1122334455/subscribed_apps'] = reply;
    const res = await runTest();
    const { text, json } = await readText(res);
    expect(res.status).toBe(502);
    expect(json).toEqual({ ok: false, error });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it.each<[string, GraphReply, string]>([
    ['Meta rejects the token', { status: 400, body: { error: { message: `bad ${PAGE_TOKEN}` } } }, 'graph_error'],
    ['Graph returns another page', { id: '5555', name: 'Other' }, 'graph_invalid'],
  ])('answers 502 with a category when %s', async (_label, reply, error) => {
    seedConfig();
    graph['/1122334455'] = reply;
    const res = await runTest();
    const { text, json } = await readText(res);
    expect(res.status).toBe(502);
    expect(json).toEqual({ ok: false, error });
    expectNoSecrets(text);
    expect(configs()[0].page_name).toBeNull();
    expectNoSecrets(loggedText());
  });
});

describe('GET /api/meta/lead-ads/forms — leadgen forms', () => {
  it('rejects an agent with 403 without calling Graph', async () => {
    seedConfig();
    h.user = agent;
    expect((await getForms()).status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 404 not_configured without a saved config', async () => {
    const res = await getForms();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'not_configured' });
  });

  it('lists the page forms from Graph with only id, name and status', async () => {
    seedConfig();
    graph['/1122334455/leadgen_forms'] = {
      data: [
        { id: '701', name: 'Ecommerce form', status: 'ACTIVE', leads_count: 9 },
        { id: '702', name: 'Scale form', status: 'ARCHIVED' },
      ],
    };
    const res = await getForms();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      ok: true,
      forms: [
        { id: '701', name: 'Ecommerce form', status: 'ACTIVE' },
        { id: '702', name: 'Scale form', status: 'ARCHIVED' },
      ],
    });
    expectNoSecrets(text);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).searchParams.get('fields')).toBe('id,name,status');
    expect(url).not.toContain(PAGE_TOKEN);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
  });

  it.each<[string, GraphReply, string]>([
    ['Meta answers an error', { status: 403, body: { error: { message: 'no permission' } } }, 'graph_error'],
    ['the payload has no data list', { data: 'nope' }, 'graph_invalid'],
  ])('answers 502 with a category when %s', async (_label, reply, error) => {
    seedConfig();
    graph['/1122334455/leadgen_forms'] = reply;
    const res = await getForms();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error });
  });
});

describe('GET /api/meta/lead-ads/submissions — received leads', () => {
  function seedIntake(accountId: string, id: string, extra: Record<string, unknown> = {}) {
    h.db.tables.lead_intakes.push({
      id,
      account_id: accountId,
      contact_id: 'contact-1',
      external_id: `lead-${id}`,
      form_id: '701',
      form_name: 'Ecommerce form',
      campaign_id: 'cmp-1',
      campaign_name: 'Synthetic Campaign',
      ad_name: 'Synthetic Ad',
      segment: 'ecommerce',
      name: 'Mario Finto',
      phone: '393331234567',
      email: 'mario@example.test',
      answers: { secret_answer: 'do-not-leak' },
      raw_payload: { raw: 'do-not-leak' },
      lead_created_at: '2026-01-15T10:00:00.000Z',
      created_at: '2026-01-15T10:00:05.000Z',
      ...extra,
    });
  }

  it('rejects an unauthenticated caller with 401', async () => {
    h.user = null;
    expect((await getSubmissions()).status).toBe(401);
  });

  it('shows a viewer their account leads with attribution, contact, segment and deal', async () => {
    seedIntake(ACCOUNT_A, 'intake-1');
    seedIntake(ACCOUNT_A, 'intake-2', { contact_id: null, phone: null, lead_created_at: null });
    seedIntake(ACCOUNT_B, 'intake-b');
    h.db.tables.deals.push({
      id: 'deal-1',
      account_id: ACCOUNT_A,
      lead_intake_id: 'intake-1',
      title: 'Lead ecommerce · Mario Finto',
      status: 'open',
    });
    h.user = viewer;
    const res = await getSubmissions();
    const { text, json } = await readText(res);
    expect(res.status).toBe(200);
    expect(json).toEqual({
      submissions: [
        {
          id: 'intake-1',
          submitted_at: '2026-01-15T10:00:00.000Z',
          form_id: '701',
          form_name: 'Ecommerce form',
          campaign_id: 'cmp-1',
          campaign_name: 'Synthetic Campaign',
          ad_name: 'Synthetic Ad',
          name: 'Mario Finto',
          phone: '393331234567',
          email: 'mario@example.test',
          segment: 'ecommerce',
          contact_id: 'contact-1',
          deal: { id: 'deal-1', title: 'Lead ecommerce · Mario Finto', status: 'open' },
        },
        {
          id: 'intake-2',
          submitted_at: '2026-01-15T10:00:05.000Z',
          form_id: '701',
          form_name: 'Ecommerce form',
          campaign_id: 'cmp-1',
          campaign_name: 'Synthetic Campaign',
          ad_name: 'Synthetic Ad',
          name: 'Mario Finto',
          phone: null,
          email: 'mario@example.test',
          segment: 'ecommerce',
          contact_id: null,
          deal: null,
        },
      ],
    });
    expect(text).not.toContain('do-not-leak');
    expect(text).not.toContain('intake-b');
  });

  it('shows the open deal of the person next to a form that joined it', async () => {
    seedIntake(ACCOUNT_A, 'the-ad');
    seedIntake(ACCOUNT_A, 'the-website');
    seedIntake(ACCOUNT_A, 'somebody-else', { contact_id: 'contact-2' });
    const deal = { account_id: ACCOUNT_A, contact_id: 'contact-1', lead_intake_id: null };
    h.db.tables.deals.push(
      { ...deal, id: 'deal-lost', title: 'Last year', status: 'lost' },
      { ...deal, id: 'deal-ad', lead_intake_id: 'the-ad', title: 'The ad', status: 'open' },
      { ...deal, id: 'deal-b', account_id: ACCOUNT_B, title: 'Not theirs', status: 'open' }
    );
    const { submissions } = await (await getSubmissions()).json();
    const shown = submissions.map((s: LeadAdsSubmission) => [s.id, s.deal?.id]);
    expect(shown).toEqual([
      ['the-ad', 'deal-ad'],
      ['the-website', 'deal-ad'],
      ['somebody-else', undefined],
    ]);
  });

  it('returns an empty list when no lead arrived', async () => {
    const res = await getSubmissions();
    expect(await res.json()).toEqual({ submissions: [] });
  });

  it('answers 500 load_failed when the intake read fails', async () => {
    h.db.failSelect.lead_intakes = true;
    const res = await getSubmissions();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed' });
  });
});
