import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LEAD_FORM_ROUTES } from '@/lib/leads/routing';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { FakeConfigDb, type FakeUser } from '@/lib/meta-lead-ads/testing/fake-config-db';
import { encrypt } from '@/lib/whatsapp/encryption';

// T4F (S16): admin backfill of Meta Lead Ads leads submitted before the
// Page was subscribed to `leadgen`. Leads are read from Graph
// (GET /{form_id}/leads), recorded through the T4 ingest exactly like the
// webhook. Only who filled in the form within the last hour gets the
// segment welcome automation; the route itself never sends WhatsApp.
// The user-scoped client is the RLS-enforcing FakeConfigDb (auth/role
// only); the service-role client is the FakeLeadDb holding every write.

const ACCOUNT = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const PIPELINE_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const STAGE_NEW_ID = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const PAGE_ID = '1494272853775018';
const FORM_ID = '1215680477458510';
const APP_SECRET = 'synthetic-app-secret-0123456789';
const PAGE_TOKEN = 'synthetic-page-token-abcdefghijkl';
const VERIFY_TOKEN = 'synthetic-verify-token-0123456789';
const ENV_PAGE_TOKEN = 'env-page-access-token-abcdef';
const ENV_SECRET = 'env-leadgen-app-secret';
const CRON_SECRET = 'synthetic-cron-secret-0123456789';
const SECRETS = [APP_SECRET, PAGE_TOKEN, VERIFY_TOKEN, ENV_PAGE_TOKEN, ENV_SECRET, CRON_SECRET];

const admin: FakeUser = { id: 'user-admin', accountId: ACCOUNT, role: 'admin' };
const agent: FakeUser = { id: 'user-agent', accountId: ACCOUNT, role: 'agent' };

const h = vi.hoisted(() => ({
  auth: null as unknown as FakeConfigDb,
  db: null as unknown as FakeLeadDb,
  user: null as FakeUser | null,
  runAutomations: vi.fn(),
  sendWhatsApp: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => h.auth.client(h.user),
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

import { POST } from './backfill/route';

const URL_BACKFILL = 'https://crm.test/api/meta/lead-ads/backfill';

function backfill(body?: unknown, raw?: string) {
  return POST(
    new Request(URL_BACKFILL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    })
  );
}

/** The scheduled (Coolify) call: shared secret header, no session. */
function cronBackfill(secret: string, body?: unknown) {
  return POST(
    new Request(URL_BACKFILL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cron-secret': secret },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
}

/** A lead shaped like a real Graph `/{form_id}/leads` item. */
function realLead(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    created_time: '2026-07-10T08:15:42+0000',
    form_id: FORM_ID,
    ad_id: '120210000000000001',
    ad_name: 'VendiOra – Ad 1',
    adset_id: '120210000000000002',
    adset_name: 'VendiOra – Adset IT',
    campaign_id: '120210000000000003',
    campaign_name: 'VENDIORA – Lead Qualification',
    platform: 'ig',
    is_organic: false,
    field_data: [
      { name: 'full_name', values: ['Giulia Bianchi'] },
      { name: 'phone_number', values: ['+393331234567'] },
      { name: 'email', values: ['giulia.bianchi@example.test'] },
      { name: 'qual_è_il_tuo_budget?', values: ['1000_3000'] },
    ],
    ...overrides,
  };
}

type Reply = Record<string, unknown> | { status: number; body: unknown };
/** Graph replies keyed by `<path>` or `<path>?after=<cursor>`. */
let graph: Record<string, Reply>;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function graphUrls(): URL[] {
  return fetchSpy.mock.calls.map((call: unknown[]) => new URL(String(call[0])));
}

function loggedText() {
  const spies = [console.error, console.warn] as unknown as ReturnType<typeof vi.fn>[];
  return JSON.stringify(spies.flatMap((s) => s.mock.calls));
}

function expectNoSecrets(text: string) {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

function seedConfig() {
  h.db.tables.meta_lead_ads_configs.push({
    id: 'cfg-1',
    account_id: ACCOUNT,
    app_id: '1234567890',
    page_id: PAGE_ID,
    app_secret_encrypted: encrypt(APP_SECRET),
    page_access_token_encrypted: encrypt(PAGE_TOKEN),
    verify_token_encrypted: encrypt(VERIFY_TOKEN),
  });
}

const totals = (counts: Record<string, number>) => ({
  received: 0,
  ingested: 0,
  duplicates: 0,
  rejected: 0,
  failed: 0,
  ...counts,
});

beforeEach(() => {
  h.auth = new FakeConfigDb();
  h.db = new FakeLeadDb({ accountId: ACCOUNT, ownerId: OWNER_ID });
  h.db.tables.pipelines.push({ id: PIPELINE_ID, account_id: ACCOUNT, name: 'Sales Pipeline' });
  h.db.tables.pipeline_stages.push({ id: STAGE_NEW_ID, pipeline_id: PIPELINE_ID, name: 'New Lead' });
  h.user = admin;
  h.runAutomations.mockReset();
  h.sendWhatsApp.mockReset();
  seedConfig();
  graph = {
    [`/${PAGE_ID}/leadgen_forms`]: {
      data: [
        { id: FORM_ID, name: 'VENDIORA – Lead Qualification – V1', status: 'ACTIVE' },
        { id: '999000111', name: 'Old form', status: 'ARCHIVED' },
      ],
    },
    [`/${FORM_ID}/leads`]: { data: [realLead('2001')] },
  };
  vi.stubEnv('META_APP_SECRET', ENV_SECRET);
  vi.stubEnv('META_LEAD_VERIFY_TOKEN', 'env-verify-token-0123456789');
  vi.stubEnv('META_PAGE_ACCESS_TOKEN', ENV_PAGE_TOKEN);
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT);
  vi.stubEnv('LEAD_PIPELINE_ID', PIPELINE_ID);
  vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', STAGE_NEW_ID);
  vi.stubEnv('META_API_VERSION', 'v22.0');
  vi.stubEnv('AUTOMATION_CRON_SECRET', CRON_SECRET);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname !== 'graph.facebook.com') throw new Error('unexpected host');
    const path = url.pathname.replace(/^\/v22\.0/, '');
    const after = url.searchParams.get('after');
    const reply = graph[after ? `${path}?after=${after}` : path];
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
  // Backfill never sends or queues a WhatsApp message.
  expect(h.sendWhatsApp).not.toHaveBeenCalled();
  expect(h.db.tables.messages).toHaveLength(0);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/meta/lead-ads/backfill — access', () => {
  it.each([
    ['anonymous', null, 401],
    ['agent', agent, 403],
  ])('rejects an %s caller with no Graph call and no write', async (_label, user, status) => {
    h.user = user;
    const before = h.db.counts();
    const res = await backfill({});
    expect(res.status).toBe(status);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.insertAttempts).toEqual([]);
    expect(h.db.counts()).toEqual(before);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('answers 404 not_configured without a saved config', async () => {
    h.db.tables.meta_lead_ads_configs = [];
    const res = await backfill({});
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'not_configured' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each<[string, string]>([
    ['malformed JSON', '{'],
    ['a JSON array', '[]'],
    ['a numeric form_id', JSON.stringify({ form_id: 1215680477458510 })],
    ['a non-numeric form_id', JSON.stringify({ form_id: '../me/accounts' })],
    ['an empty form_id', JSON.stringify({ form_id: '' })],
  ])('rejects %s with 400 and no Graph call or write', async (_label, raw) => {
    const res = await backfill(undefined, raw);
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.ok).toBe(false);
    expect(['invalid_body', 'invalid_form_id']).toContain(json.error);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.insertAttempts).toEqual([]);
  });
});

describe('POST /api/meta/lead-ads/backfill — recording past leads', () => {
  it('records a real-shaped lead from each ACTIVE form with contact and deal, without automations', async () => {
    const res = await backfill();
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({
      ok: true,
      forms: [
        {
          id: FORM_ID,
          name: 'VENDIORA – Lead Qualification – V1',
          ...totals({ received: 1, ingested: 1 }),
        },
      ],
      ...totals({ received: 1, ingested: 1 }),
    });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());

    // Only the ACTIVE form is read; the token travels in the header only.
    const urls = graphUrls();
    expect(urls.map((u) => u.pathname)).toEqual([
      `/v22.0/${PAGE_ID}/leadgen_forms`,
      `/v22.0/${FORM_ID}/leads`,
    ]);
    expect(urls[1].searchParams.get('limit')).toBe('100');
    expect(urls[1].searchParams.get('fields')?.split(',')).toEqual(
      expect.arrayContaining(['id', 'created_time', 'field_data', 'form_id', 'campaign_name'])
    );
    for (const call of fetchSpy.mock.calls as [string, RequestInit][]) {
      expect(call[0]).not.toContain(PAGE_TOKEN);
      expect((call[1].headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
    }

    expect(h.db.tables.lead_intakes).toHaveLength(1);
    const intake = h.db.tables.lead_intakes[0];
    expect(intake).toMatchObject({
      account_id: ACCOUNT,
      external_id: '2001',
      external_id_kind: 'meta_lead_id',
      page_id: PAGE_ID,
      form_id: FORM_ID,
      campaign_name: 'VENDIORA – Lead Qualification',
      ad_id: '120210000000000001',
      name: 'Giulia Bianchi',
      phone: '393331234567',
      email: 'giulia.bianchi@example.test',
    });
    expect(h.db.tables.contacts).toHaveLength(1);
    expect(h.db.tables.contacts[0]).toMatchObject({ account_id: ACCOUNT, phone: '393331234567' });
    expect(intake.contact_id).toBe(h.db.tables.contacts[0].id);

    // The segment tag is linked like a webhook lead, but no tag_added
    // dispatch starts the welcome automation.
    const segmentTag = h.db.tables.tags.find((t) => String(t.name).startsWith('segment:'));
    expect(segmentTag).toBeDefined();
    expect(h.db.tables.contact_tags).toEqual(
      expect.arrayContaining([expect.objectContaining({ tag_id: segmentTag?.id })])
    );
    expect(h.runAutomations).not.toHaveBeenCalled();

    // The env pipeline applies: LEAD_INTAKE_ACCOUNT_ID is this account.
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({
      account_id: ACCOUNT,
      pipeline_id: PIPELINE_ID,
      stage_id: STAGE_NEW_ID,
      lead_intake_id: intake.id,
      contact_id: intake.contact_id,
    });
  });

  it('counts an exact rerun as duplicates and leaves every table unchanged', async () => {
    expect((await backfill({})).status).toBe(200);
    const before = h.db.counts();
    const attempts = h.db.insertAttempts.length;

    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      forms: [
        {
          id: FORM_ID,
          name: 'VENDIORA – Lead Qualification – V1',
          ...totals({ received: 1, duplicates: 1 }),
        },
      ],
      ...totals({ received: 1, duplicates: 1 }),
    });
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attempts);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('skips the env pipeline when LEAD_INTAKE_ACCOUNT_ID is another account', async () => {
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e');
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.deals).toHaveLength(0);
  });

  it('backfills only the requested form_id without listing forms', async () => {
    graph[`/555666777/leads`] = { data: [realLead('2101', { form_id: '555666777' })] };
    const res = await backfill({ form_id: '555666777' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      forms: [{ id: '555666777', name: null, ...totals({ received: 1, ingested: 1 }) }],
      ...totals({ received: 1, ingested: 1 }),
    });
    expect(graphUrls().map((u) => u.pathname)).toEqual(['/v22.0/555666777/leads']);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({ external_id: '2101', form_id: '555666777' });
  });

  it('rejects a lead with neither phone nor email and records nothing for it', async () => {
    graph[`/${FORM_ID}/leads`] = {
      data: [
        realLead('2201', {
          field_data: [
            { name: 'full_name', values: ['Senza Contatti'] },
            { name: 'phone_number', values: ['abc'] },
          ],
        }),
        realLead('2202'),
      ],
    };
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      ...totals({ received: 2, ingested: 1, rejected: 1 }),
    });
    expect(h.db.tables.lead_intakes.map((i) => i.external_id)).toEqual(['2202']);
    expect(h.db.tables.contacts).toHaveLength(1);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });
});

describe('POST /api/meta/lead-ads/backfill — stored-credential pipeline', () => {
  it('creates the deal for the matching stored account without META_PAGE_ACCESS_TOKEN', async () => {
    vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
    vi.stubEnv('META_APP_SECRET', '');
    vi.stubEnv('META_LEAD_VERIFY_TOKEN', '');
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 1, ingested: 1 }) });
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({
      account_id: ACCOUNT,
      pipeline_id: PIPELINE_ID,
      stage_id: STAGE_NEW_ID,
      lead_intake_id: h.db.tables.lead_intakes[0].id,
    });
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it.each([['another account', '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e'], ['an invalid id', 'not-a-uuid'], ['no id', '']])(
    'creates no deal when LEAD_INTAKE_ACCOUNT_ID is %s and no META_PAGE_ACCESS_TOKEN',
    async (_label, envAccount) => {
      vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
      vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', envAccount);
      const res = await backfill({});
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
      expect(h.db.tables.lead_intakes).toHaveLength(1);
      expect(h.db.tables.deals).toHaveLength(0);
    }
  );
});

describe('POST /api/meta/lead-ads/backfill — repairing unrouted intakes', () => {
  const OTHER_ACCOUNT = '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e';
  const routes = LEAD_FORM_ROUTES as Record<string, (typeof LEAD_FORM_ROUTES)[string]>;

  function contactTagNames(contactId: unknown): string[] {
    return h.db.tables.contact_tags
      .filter((ct) => ct.contact_id === contactId)
      .map((ct) => String(h.db.tables.tags.find((t) => t.id === ct.tag_id)?.name))
      .sort();
  }

  function writes() {
    return {
      counts: h.db.counts(),
      inserts: h.db.insertAttempts.length,
      updates: h.db.updateAttempts.length,
      deletes: h.db.deleteAttempts.length,
    };
  }

  /** Reproduce the live state: imported while the form had no route, no deal. */
  async function importWithRoute(route: (typeof LEAD_FORM_ROUTES)[string] | undefined) {
    const saved = routes[FORM_ID];
    if (route) routes[FORM_ID] = route;
    else delete routes[FORM_ID];
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', OTHER_ACCOUNT);
    try {
      expect((await backfill({})).status).toBe(200);
    } finally {
      if (saved) routes[FORM_ID] = saved;
      else delete routes[FORM_ID];
      vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT);
    }
  }

  it('repairs an unrouted duplicate to ecommerce with a deal and no automation, then is stable', async () => {
    await importWithRoute(undefined);
    const intake = h.db.tables.lead_intakes[0];
    expect(intake).toMatchObject({ segment: 'unrouted', tags: ['segment:unrouted'] });
    expect(contactTagNames(intake.contact_id)).toEqual(['segment:unrouted']);
    expect(h.db.tables.deals).toHaveLength(0);

    vi.stubEnv('META_PAGE_ACCESS_TOKEN', '');
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 1, duplicates: 1 }) });

    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({
      id: intake.id,
      contact_id: intake.contact_id,
      segment: 'ecommerce',
      tags: ['form:vendiora-v1', 'segment:ecommerce'],
    });
    expect(contactTagNames(intake.contact_id)).toEqual(['form:vendiora-v1', 'segment:ecommerce']);
    expect(h.db.tables.contacts).toHaveLength(1);
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({ lead_intake_id: intake.id, pipeline_id: PIPELINE_ID });
    expect(h.runAutomations).not.toHaveBeenCalled();

    // An identical rerun changes nothing.
    const before = writes();
    const again = await backfill({});
    expect(await again.json()).toMatchObject({ ok: true, ...totals({ received: 1, duplicates: 1 }) });
    expect(writes()).toEqual(before);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({ segment: 'ecommerce' });
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('repairs to scale when the stored answers select it', async () => {
    graph[`/${FORM_ID}/leads`] = {
      data: [
        realLead('2003', {
          field_data: [
            { name: 'phone_number', values: ['+393331234567'] },
            { name: 'punto_di_partenza', values: ['negozio_esistente_poche_vendite'] },
          ],
        }),
      ],
    };
    await importWithRoute(undefined);
    const res = await backfill({});
    expect(await res.json()).toMatchObject({ duplicates: 1 });
    const intake = h.db.tables.lead_intakes[0];
    expect(intake).toMatchObject({ segment: 'scale', tags: ['form:vendiora-v1', 'segment:scale'] });
    expect(contactTagNames(intake.contact_id)).toEqual(['form:vendiora-v1', 'segment:scale']);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('does not rewrite an intake that is already routed', async () => {
    await importWithRoute({ formKey: 'sito-c', defaultSegment: 'sito' });
    const intake = { ...h.db.tables.lead_intakes[0] };
    expect(intake).toMatchObject({ segment: 'sito', tags: ['form:sito-c', 'segment:sito'] });
    const tagsBefore = contactTagNames(intake.contact_id);
    const updates = h.db.updateAttempts.length;
    const deletes = h.db.deleteAttempts.length;

    const res = await backfill({});
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 1, duplicates: 1 }) });
    expect(h.db.tables.lead_intakes[0]).toEqual(intake);
    expect(contactTagNames(intake.contact_id)).toEqual(tagsBefore);
    expect(h.db.updateAttempts.length).toBe(updates);
    expect(h.db.deleteAttempts.length).toBe(deletes);
    // Only the missing deal is self-healed.
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('keeps segment:unrouted on a contact that still has another unrouted intake', async () => {
    const UNKNOWN_FORM = '777888999';
    (graph[`/${PAGE_ID}/leadgen_forms`] as { data: unknown[] }).data.push({
      id: UNKNOWN_FORM,
      name: 'Unknown form',
      status: 'ACTIVE',
    });
    graph[`/${UNKNOWN_FORM}/leads`] = { data: [realLead('2901', { form_id: UNKNOWN_FORM })] };
    await importWithRoute(undefined);
    expect(h.db.tables.lead_intakes.map((i) => i.segment)).toEqual(['unrouted', 'unrouted']);

    const res = await backfill({});
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 2, duplicates: 2 }) });
    const [repaired, unknown] = h.db.tables.lead_intakes;
    expect(repaired).toMatchObject({ external_id: '2001', segment: 'ecommerce' });
    expect(unknown).toMatchObject({ external_id: '2901', segment: 'unrouted', tags: ['segment:unrouted'] });
    expect(repaired.contact_id).toBe(unknown.contact_id);
    expect(contactTagNames(repaired.contact_id)).toEqual([
      'form:vendiora-v1',
      'segment:ecommerce',
      'segment:unrouted',
    ]);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });
});

describe('POST /api/meta/lead-ads/backfill — Graph paging and failures', () => {
  it('follows paging.cursors.after while paging.next exists, never the raw next URL', async () => {
    const leakyNext = `https://graph.facebook.com/v22.0/${FORM_ID}/leads?access_token=${PAGE_TOKEN}&after=CUR1`;
    graph[`/${FORM_ID}/leads`] = {
      data: [realLead('2301')],
      paging: { cursors: { before: 'B0', after: 'CUR1' }, next: leakyNext },
    };
    graph[`/${FORM_ID}/leads?after=CUR1`] = {
      data: [realLead('2302', { field_data: [{ name: 'email', values: ['p2@example.test'] }] })],
      paging: { cursors: { before: 'B1', after: 'CUR2' } },
    };
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 2, ingested: 2 }) });

    const leadCalls = graphUrls().filter((u) => u.pathname.endsWith('/leads'));
    expect(leadCalls).toHaveLength(2);
    expect(leadCalls[0].searchParams.get('after')).toBeNull();
    expect(leadCalls[1].searchParams.get('after')).toBe('CUR1');
    for (const u of graphUrls()) expect(u.searchParams.get('access_token')).toBeNull();
    expect(h.db.tables.lead_intakes.map((i) => i.external_id)).toEqual(['2301', '2302']);
  });

  it('stops after 10 pages even when Graph keeps announcing a next page', async () => {
    for (let page = 0; page < 12; page += 1) {
      const key = page === 0 ? `/${FORM_ID}/leads` : `/${FORM_ID}/leads?after=C${page}`;
      graph[key] = {
        data: [realLead(`24${String(page).padStart(2, '0')}`)],
        paging: { cursors: { after: `C${page + 1}` }, next: 'https://graph.facebook.com/next' },
      };
    }
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, received: 10 });
    expect(graphUrls().filter((u) => u.pathname.endsWith('/leads'))).toHaveLength(10);
  });

  it.each<[string, Reply, string]>([
    ['Meta rejects the token', { status: 400, body: { error: { message: `bad ${PAGE_TOKEN}` } } }, 'graph_error'],
    ['the leads payload has no data list', { data: 'nope' }, 'graph_invalid'],
    ['a lead has no string id', { data: [{ id: 2501, field_data: [] }] }, 'graph_invalid'],
  ])('answers 502 with a category and writes nothing when %s', async (_label, reply, error) => {
    graph[`/${FORM_ID}/leads`] = reply;
    const res = await backfill({});
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toEqual({ ok: false, error });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());
    expect(h.db.insertAttempts).toEqual([]);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('answers 502 when the forms list fails, with no lead read', async () => {
    graph[`/${PAGE_ID}/leadgen_forms`] = { status: 403, body: { error: { message: PAGE_TOKEN } } };
    const res = await backfill({});
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'graph_error' });
    expectNoSecrets(text);
    expect(graphUrls()).toHaveLength(1);
    expect(h.db.insertAttempts).toEqual([]);
  });
});

describe('POST /api/meta/lead-ads/backfill — scheduled cron secret (S16)', () => {
  beforeEach(() => {
    // The scheduler has no browser session.
    h.user = null;
  });

  function expectNoWork(before: ReturnType<FakeLeadDb['counts']>) {
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db.insertAttempts).toEqual([]);
    expect(h.db.updateAttempts).toEqual([]);
    expect(h.db.deleteAttempts).toEqual([]);
    expect(h.db.counts()).toEqual(before);
    expect(h.runAutomations).not.toHaveBeenCalled();
  }

  it.each([
    ['a wrong secret of the same length', CRON_SECRET.replace(/.$/, 'X')],
    ['a shorter secret', 'nope'],
    ['an empty secret', ''],
  ])('answers 401 for %s with no Graph call and no write', async (_label, secret) => {
    const before = h.db.counts();
    const res = await cronBackfill(secret, {});
    const text = await res.text();
    expect(res.status).toBe(401);
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'unauthorized' });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());
    expectNoWork(before);
  });

  it('answers 401 for a wrong secret even with an admin session', async () => {
    h.user = admin;
    const before = h.db.counts();
    const res = await cronBackfill('wrong-secret', {});
    expect(res.status).toBe(401);
    expectNoWork(before);
  });

  it('answers 503 when AUTOMATION_CRON_SECRET is not configured', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '');
    const before = h.db.counts();
    const res = await cronBackfill(CRON_SECRET, {});
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'cron_not_configured' });
    expectNoSecrets(text);
    expectNoWork(before);
  });

  it('ingests a new lead for the env account with {} and no automation or WhatsApp', async () => {
    const res = await cronBackfill(CRON_SECRET, {});
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({
      ok: true,
      forms: [
        {
          id: FORM_ID,
          name: 'VENDIORA – Lead Qualification – V1',
          ...totals({ received: 1, ingested: 1 }),
        },
      ],
      ...totals({ received: 1, ingested: 1 }),
    });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());
    for (const call of fetchSpy.mock.calls as [string, RequestInit][]) {
      expect((call[1].headers as Record<string, string>).authorization).toBe(`Bearer ${PAGE_TOKEN}`);
    }
    expect(h.db.tables.lead_intakes).toHaveLength(1);
    expect(h.db.tables.lead_intakes[0]).toMatchObject({ account_id: ACCOUNT, external_id: '2001' });
    expect(h.db.tables.contacts).toHaveLength(1);
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({ pipeline_id: PIPELINE_ID, stage_id: STAGE_NEW_ID });
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  describe('the welcome', () => {
    const submitted = (minutesAgo: number) => {
      const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
      graph[`/${FORM_ID}/leads`] = {
        data: [realLead('3001', { created_time: at.replace(/\.\d+Z$/, '+0000') })],
      };
    };

    it('starts once for who filled in the form minutes ago', async () => {
      submitted(1);
      await cronBackfill(CRON_SECRET, {});
      await cronBackfill(CRON_SECRET, {});
      expect(h.runAutomations).toHaveBeenCalledTimes(1);
      const segmentTag = h.db.tables.tags.find((t) => String(t.name).startsWith('segment:'));
      expect(h.runAutomations.mock.calls[0][0]).toMatchObject({
        accountId: ACCOUNT,
        triggerType: 'tag_added',
        contactId: h.db.tables.contacts[0].id,
        context: { tag_id: segmentTag?.id },
      });
    });

    it.each([
      ['more than an hour ago', () => submitted(61)],
      [
        'at an unreadable time',
        () => {
          graph[`/${FORM_ID}/leads`] = { data: [realLead('3001', { created_time: 'soon' })] };
        },
      ],
    ])('stays quiet for a form filled in %s, and records the lead', async (_label, arrange) => {
      arrange();
      expect(await (await cronBackfill(CRON_SECRET, {})).json()).toMatchObject({ ingested: 1 });
      expect(h.runAutomations).not.toHaveBeenCalled();
    });
  });

  it('accepts an empty body like the admin path', async () => {
    const res = await cronBackfill(CRON_SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
  });

  it('is duplicate-only on rerun and leaves every table unchanged', async () => {
    expect((await cronBackfill(CRON_SECRET, {})).status).toBe(200);
    const before = h.db.counts();
    const attempts = h.db.insertAttempts.length;

    const res = await cronBackfill(CRON_SECRET, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      forms: [
        {
          id: FORM_ID,
          name: 'VENDIORA – Lead Qualification – V1',
          ...totals({ received: 1, duplicates: 1 }),
        },
      ],
      ...totals({ received: 1, duplicates: 1 }),
    });
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attempts);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('treats a lead already backfilled by an admin as a duplicate', async () => {
    h.user = admin;
    expect((await backfill({})).status).toBe(200);
    h.user = null;
    const res = await cronBackfill(CRON_SECRET, {});
    expect(await res.json()).toMatchObject({ ok: true, ...totals({ received: 1, duplicates: 1 }) });
  });

  it.each([
    ['no LEAD_INTAKE_ACCOUNT_ID', ''],
    ['an invalid LEAD_INTAKE_ACCOUNT_ID', 'not-a-uuid'],
    ['an account without a saved config', '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e'],
  ])('answers 404 not_configured for %s with no Graph call', async (_label, envAccount) => {
    vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', envAccount);
    const before = h.db.counts();
    const res = await cronBackfill(CRON_SECRET, {});
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'not_configured' });
    expectNoWork(before);
  });

  it('rejects an invalid form_id with 400 like the admin path', async () => {
    const res = await cronBackfill(CRON_SECRET, { form_id: '../me/accounts' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_form_id' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 502 with a category on a Graph failure', async () => {
    graph[`/${FORM_ID}/leads`] = { status: 400, body: { error: { message: `bad ${PAGE_TOKEN}` } } };
    const res = await cronBackfill(CRON_SECRET, {});
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'graph_error' });
    expectNoSecrets(text);
    expectNoSecrets(loggedText());
    expect(h.db.insertAttempts).toEqual([]);
  });

  it('leaves the admin path unchanged when no cron header is sent', async () => {
    vi.stubEnv('AUTOMATION_CRON_SECRET', '');
    expect((await backfill({})).status).toBe(401);
    h.user = admin;
    const res = await backfill({});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ingested: 1 });
  });
});
