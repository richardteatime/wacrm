import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { encrypt } from '@/lib/whatsapp/encryption';

// T4D: Meta Lead Ads configurations saved in the CRM drive the direct
// leadgen webhook — verify token, signature secret, account and page
// token — while the env single-account setup keeps working as fallback.

const ENV_ACCOUNT = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const STORED_ACCOUNT = '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ENV_SECRET = 'env-leadgen-app-secret';
const ENV_VERIFY = 'env-verify-token-0123456789';
const ENV_PAGE_TOKEN = 'env-page-access-token-abcdef';
const STORED_SECRET = 'stored-leadgen-app-secret';
const STORED_VERIFY = 'stored-verify-token-0123456789';
const STORED_PAGE_TOKEN = 'stored-page-access-token-xyz';
const STORED_PAGE = '1122334455';
const SECRETS = [ENV_SECRET, ENV_VERIFY, ENV_PAGE_TOKEN, STORED_SECRET, STORED_VERIFY, STORED_PAGE_TOKEN];

const h = vi.hoisted(() => ({
  db: null as unknown as FakeLeadDb,
  runAutomations: vi.fn(),
  sendWhatsApp: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => h.db.from(table) }),
}));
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

function sign(raw: string, secret: string) {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

function post(body: unknown, secret: string) {
  const raw = JSON.stringify(body);
  return POST(
    new Request(URL_BASE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) },
      body: raw,
    })
  );
}

function verify(token: string) {
  const qs = new URLSearchParams({
    'hub.mode': 'subscribe',
    'hub.verify_token': token,
    'hub.challenge': '1158201444',
  });
  return GET(new Request(`${URL_BASE}?${qs}`));
}

function delivery(pageId: string, leadgenId: string) {
  return {
    object: 'page',
    entry: [
      {
        id: pageId,
        time: 1768471200,
        changes: [
          {
            field: 'leadgen',
            value: { leadgen_id: leadgenId, page_id: pageId, form_id: 'synthetic-form-ecommerce' },
          },
        ],
      },
    ],
  };
}

function graphLead(id: string) {
  return {
    id,
    created_time: '2026-01-15T10:00:00+0000',
    form_id: 'synthetic-form-ecommerce',
    campaign_name: 'Synthetic Campaign',
    field_data: [
      { name: 'full_name', values: ['Mario Finto'] },
      { name: 'phone_number', values: ['333 123 4567'] },
    ],
  };
}

let fetchSpy: ReturnType<typeof vi.spyOn>;

function storeConfig(overrides: Record<string, unknown> = {}) {
  h.db.tables.accounts.push({ id: STORED_ACCOUNT, owner_user_id: OWNER_ID });
  h.db.tables.meta_lead_ads_configs.push({
    id: 'cfg-1',
    account_id: STORED_ACCOUNT,
    app_id: '1234567890',
    page_id: STORED_PAGE,
    app_secret_encrypted: encrypt(STORED_SECRET),
    page_access_token_encrypted: encrypt(STORED_PAGE_TOKEN),
    verify_token_encrypted: encrypt(STORED_VERIFY),
    ...overrides,
  });
}

function authHeaders(): string[] {
  return fetchSpy.mock.calls.map((call: unknown[]) =>
    String(((call[1] as RequestInit).headers as Record<string, string>).authorization)
  );
}

function loggedText() {
  const spies = [console.error, console.warn] as unknown as ReturnType<typeof vi.fn>[];
  return JSON.stringify(spies.flatMap((s) => s.mock.calls));
}

beforeEach(() => {
  h.db = new FakeLeadDb({ accountId: ENV_ACCOUNT, ownerId: OWNER_ID });
  vi.stubEnv('META_APP_SECRET', ENV_SECRET);
  vi.stubEnv('META_LEAD_VERIFY_TOKEN', ENV_VERIFY);
  vi.stubEnv('META_PAGE_ACCESS_TOKEN', ENV_PAGE_TOKEN);
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ENV_ACCOUNT);
  vi.stubEnv('LEAD_PIPELINE_ID', '');
  vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', '');
  vi.stubEnv('META_API_VERSION', 'v22.0');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const id = new URL(String(input)).pathname.split('/').pop() ?? '';
    return Response.json(graphLead(id));
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET verification with stored configurations', () => {
  it('accepts a stored verify token and still accepts the env token', async () => {
    storeConfig();
    const stored = await verify(STORED_VERIFY);
    expect(stored.status).toBe(200);
    expect(await stored.text()).toBe('1158201444');
    const env = await verify(ENV_VERIFY);
    expect(env.status).toBe(200);
  });

  it('accepts a stored verify token without any env configuration', async () => {
    storeConfig();
    vi.stubEnv('META_LEAD_VERIFY_TOKEN', '');
    vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', '');
    expect((await verify(STORED_VERIFY)).status).toBe(200);
    expect((await verify(ENV_VERIFY)).status).toBe(403);
  });

  it('rejects a token matching neither with 403', async () => {
    storeConfig();
    const res = await verify(`${STORED_VERIFY}x`);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: 'forbidden' });
  });

  it('fails closed with 503 when neither env nor a stored config exists', async () => {
    vi.stubEnv('META_LEAD_VERIFY_TOKEN', '');
    const res = await verify(STORED_VERIFY);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'webhook_not_configured' });
  });

  it('falls back to the env token when the stored lookup fails', async () => {
    storeConfig();
    const from = h.db.from.bind(h.db);
    vi.spyOn(h.db, 'from').mockImplementation((table: string) => {
      if (table === 'meta_lead_ads_configs') throw new Error('relation does not exist');
      return from(table);
    });
    expect((await verify(ENV_VERIFY)).status).toBe(200);
    expect((await verify(STORED_VERIFY)).status).toBe(403);
    expect(loggedText()).not.toContain('relation');
  });
});

describe('POST leadgen with stored configurations', () => {
  it('records a stored page lead in its account with its page token', async () => {
    storeConfig();
    const res = await post(delivery(STORED_PAGE, '9001'), STORED_SECRET);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({
      ok: true,
      received: 1,
      ingested: 1,
      duplicates: 0,
      rejected: 0,
      ignored: 0,
    });
    expect(authHeaders()).toEqual([`Bearer ${STORED_PAGE_TOKEN}`]);
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({
      account_id: STORED_ACCOUNT,
      external_id: '9001',
      page_id: STORED_PAGE,
    });
    expect(h.db.tables.contacts[0].account_id).toBe(STORED_ACCOUNT);
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
      expect(loggedText()).not.toContain(secret);
    }
  });

  it('works with only a stored configuration (no env webhook config)', async () => {
    storeConfig();
    vi.stubEnv('META_LEAD_VERIFY_TOKEN', '');
    vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', '');
    const res = await post(delivery(STORED_PAGE, '9002'), STORED_SECRET);
    expect(res.status).toBe(200);
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.lead_intakes[0].account_id).toBe(STORED_ACCOUNT);
  });

  it('keeps the env fallback for pages without a stored config', async () => {
    storeConfig();
    const res = await post(delivery('page-1', '9003'), ENV_SECRET);
    expect(res.status).toBe(200);
    expect(authHeaders()).toEqual([`Bearer ${ENV_PAGE_TOKEN}`]);
    expect(h.db.tables.lead_intakes[0].account_id).toBe(ENV_ACCOUNT);
  });

  it('rejects a stored page lead signed with another app secret, without Graph or writes', async () => {
    storeConfig();
    const res = await post(delivery(STORED_PAGE, '9004'), ENV_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 0, rejected: 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });

  it('rejects an unbound page signed only with a stored secret', async () => {
    storeConfig();
    const res = await post(delivery('page-1', '9005'), STORED_SECRET);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 0, rejected: 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });

  it('rejects a signature matching no env or stored secret with 401 before parsing', async () => {
    storeConfig();
    const res = await post(delivery(STORED_PAGE, '9006'), 'attacker-secret');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_signature' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });

  it('creates the pipeline deal for the matching stored account without META_* env credentials', async () => {
    storeConfig();
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', STORED_ACCOUNT);
    vi.stubEnv('META_APP_SECRET', '');
    vi.stubEnv('META_LEAD_VERIFY_TOKEN', '');
    vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
    const pipelineId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
    const stageId = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
    vi.stubEnv('LEAD_PIPELINE_ID', pipelineId);
    vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', stageId);
    h.db.tables.pipelines.push({ id: pipelineId, account_id: STORED_ACCOUNT, name: 'Lead test' });
    h.db.tables.pipeline_stages.push({ id: stageId, pipeline_id: pipelineId, name: 'Nuovo' });

    const res = await post(delivery(STORED_PAGE, '9010'), STORED_SECRET);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({
      account_id: STORED_ACCOUNT,
      lead_intake_id: h.db.tables.lead_intakes[0].id,
      stage_id: stageId,
    });
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    expect(h.sendWhatsApp).not.toHaveBeenCalled();
  });

  it('skips the env pipeline for a stored account other than LEAD_INTAKE_ACCOUNT_ID', async () => {
    storeConfig();
    // Pipeline ids of the env account: applying them to the stored
    // account would fail the delivery forever.
    vi.stubEnv('LEAD_PIPELINE_ID', '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d');
    vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e');
    const res = await post(delivery(STORED_PAGE, '9007'), STORED_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
    expect(h.db.tables.deals).toHaveLength(0);
    expect(h.db.tables.messages).toHaveLength(0);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    expect(h.runAutomations.mock.calls[0][0]).toMatchObject({
      accountId: STORED_ACCOUNT,
      triggerType: 'tag_added',
    });
    expect(h.sendWhatsApp).not.toHaveBeenCalled();
  });

  it('ignores a stored config whose secrets cannot be decrypted', async () => {
    storeConfig({ app_secret_encrypted: 'not:valid' });
    const res = await post(delivery(STORED_PAGE, '9008'), STORED_SECRET);
    expect(res.status).toBe(401);
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });

  it('fails closed for a saved Page with an unreadable secret, never using the env account', async () => {
    storeConfig({ app_secret_encrypted: 'not:valid' });
    const res = await post(delivery(STORED_PAGE, '9010'), ENV_SECRET);
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toMatchObject({ ok: false, error: 'retry_later', ingested: 0, failed: 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.insertAttempts).toEqual([]);
    expect(h.db.tables.lead_intakes).toHaveLength(0);
    expect(h.db.tables.contacts).toHaveLength(0);
    for (const secret of SECRETS) {
      expect(text).not.toContain(secret);
      expect(loggedText()).not.toContain(secret);
    }
  });

  it('keeps env fallback pages working next to an unreadable saved Page', async () => {
    storeConfig({ app_secret_encrypted: 'not:valid' });
    const res = await post(delivery('page-1', '9011'), ENV_SECRET);
    expect(res.status).toBe(200);
    expect(authHeaders()).toEqual([`Bearer ${ENV_PAGE_TOKEN}`]);
    expect(h.db.tables.lead_intakes[0].account_id).toBe(ENV_ACCOUNT);
  });

  it('routes a saved Page to its account and token even when its app secret equals the env one', async () => {
    storeConfig({ app_secret_encrypted: encrypt(ENV_SECRET) });
    const res = await post(delivery(STORED_PAGE, '9012'), ENV_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
    expect(authHeaders()).toEqual([`Bearer ${STORED_PAGE_TOKEN}`]);
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.lead_intakes[0].account_id).toBe(STORED_ACCOUNT);
    expect(h.db.tables.contacts[0].account_id).toBe(STORED_ACCOUNT);
  });

  it('asks Meta to retry when the stored lookup fails, writing nothing', async () => {
    storeConfig();
    const from = h.db.from.bind(h.db);
    vi.spyOn(h.db, 'from').mockImplementation((table: string) => {
      if (table === 'meta_lead_ads_configs') throw new Error('relation does not exist');
      return from(table);
    });
    const res = await post(delivery('page-1', '9009'), ENV_SECRET);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'retry_later' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });
});
