import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

// T5 slice 1: the direct Meta webhook creates the same single pipeline
// deal per ingested phone lead, and a duplicate delivery repairs a
// missing deal without a Graph call or a second deal.

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const PIPELINE_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const STAGE_NEW_ID = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const APP_SECRET = 'test-leadgen-app-secret';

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

import { POST } from './route';

function post(body: unknown) {
  const raw = JSON.stringify(body);
  const signature = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
  return POST(
    new Request('https://crm.test/api/meta/leadgen/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body: raw,
    })
  );
}

function delivery(...ids: string[]) {
  return {
    object: 'page',
    entry: [
      {
        id: 'page-1',
        time: 1768471200,
        changes: ids.map((id) => ({
          field: 'leadgen',
          value: { leadgen_id: id, page_id: 'page-1', form_id: 'synthetic-form-ecommerce' },
        })),
      },
    ],
  };
}

function graphLead(id: string, phone: string) {
  return {
    id,
    created_time: '2026-01-15T10:00:00+0000',
    form_id: 'synthetic-form-ecommerce',
    field_data: [
      { name: 'full_name', values: ['Mario Finto'] },
      { name: 'phone_number', values: [phone] },
    ],
  };
}

let graph: Record<string, unknown>;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function graphCalls(): number {
  return fetchSpy.mock.calls.length;
}

beforeEach(() => {
  h.db = new FakeLeadDb({ accountId: ACCOUNT_ID, ownerId: OWNER_ID });
  h.db.tables.pipelines.push({ id: PIPELINE_ID, account_id: ACCOUNT_ID, name: 'Lead test' });
  h.db.tables.pipeline_stages.push({ id: STAGE_NEW_ID, pipeline_id: PIPELINE_ID, name: 'Nuovo' });
  graph = { '1001': graphLead('1001', '333 123 4567') };
  vi.stubEnv('META_APP_SECRET', APP_SECRET);
  vi.stubEnv('META_LEAD_VERIFY_TOKEN', 'synthetic-verify-token-0123456789');
  vi.stubEnv('META_PAGE_ACCESS_TOKEN', 'synthetic-page-access-token-abcdef');
  vi.stubEnv('META_API_VERSION', 'v22.0');
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('LEAD_PIPELINE_ID', PIPELINE_ID);
  vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', STAGE_NEW_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const id = new URL(String(input)).pathname.split('/').pop() ?? '';
    if (!(id in graph)) throw new Error('unexpected fetch');
    return Response.json(graph[id]);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  expect(h.db.tables.messages).toHaveLength(0);
  expect(h.sendWhatsApp).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ok = (counts: Record<string, number>) => ({
  ok: true,
  received: 1,
  ingested: 0,
  duplicates: 0,
  rejected: 0,
  ignored: 0,
  ...counts,
});

describe('POST /api/meta/leadgen/webhook — automatic pipeline deal', () => {
  it('creates no deal when pipeline mode is absent', async () => {
    vi.stubEnv('LEAD_PIPELINE_ID', '');
    vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', '');

    const res = await post(delivery('1001'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok({ ingested: 1 }));
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 0 });
  });

  it.each<[string, Record<string, string>]>([
    ['only one variable is set', { LEAD_PIPELINE_STAGE_NEW_ID: '' }],
    ['a variable is not a UUID', { LEAD_PIPELINE_ID: 'nuovo' }],
  ])('fails closed with 503 and no Graph call or write when %s', async (_label, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);

    const res = await post(delivery('1001'));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'webhook_not_configured' });
    expect(graphCalls()).toBe(0);
    expect(h.db.insertAttempts).toEqual([]);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 0, contacts: 0, deals: 0 });
  });

  it('creates one Nuovo deal for a new lead and leaves counts unchanged on a retried delivery', async () => {
    const res = await post(delivery('1001'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok({ ingested: 1 }));
    const intake = h.db.tables.lead_intakes[0];
    expect(h.db.tables.deals).toHaveLength(1);
    expect(h.db.tables.deals[0]).toMatchObject({
      account_id: ACCOUNT_ID,
      pipeline_id: PIPELINE_ID,
      stage_id: STAGE_NEW_ID,
      contact_id: intake.contact_id,
      lead_intake_id: intake.id,
      title: 'Lead ecommerce · Mario Finto',
      value: 0,
      currency: 'EUR',
      status: 'open',
    });

    const before = h.db.counts();
    const attempts = h.db.insertAttempts.length;
    const callsBefore = graphCalls();
    const retry = await post(delivery('1001'));

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(ok({ duplicates: 1 }));
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attempts);
    expect(graphCalls()).toBe(callsBefore);
  });

  it('dispatches tag_added on the segment tag once, and not on a retried delivery', async () => {
    const res = await post(delivery('1001'));

    expect(res.status).toBe(200);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    const call = h.runAutomations.mock.calls[0][0];
    expect(call.accountId).toBe(ACCOUNT_ID);
    expect(call.triggerType).toBe('tag_added');
    expect(call.contactId).toBe(h.db.tables.contacts[0].id);
    expect(call.context.tag_id).toBe(
      h.db.tables.tags.find((t) => t.name === 'segment:ecommerce')?.id
    );
    expect(call.context.tag_id).toBeDefined();

    h.runAutomations.mockClear();
    const before = h.db.counts();
    const retry = await post(delivery('1001'));

    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(ok({ duplicates: 1 }));
    expect(h.runAutomations).not.toHaveBeenCalled();
    expect(h.db.counts()).toEqual(before);
  });

  it('asks for a retry when the deal write fails, then repairs the deal without a Graph call', async () => {
    h.db.failInserts.deals = 1;

    const failed = await post(delivery('1001'));
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ ok: false, error: 'retry_later', failed: 1 });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 0 });

    const callsBefore = graphCalls();
    const retry = await post(delivery('1001'));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(ok({ duplicates: 1 }));
    expect(graphCalls()).toBe(callsBefore);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 1 });
    expect(h.db.tables.deals[0].lead_intake_id).toBe(h.db.tables.lead_intakes[0].id);
  });

  it('creates a single deal when the same delivery arrives concurrently', async () => {
    const [a, b] = await Promise.all([post(delivery('1001')), post(delivery('1001'))]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 1 });
  });

  it('policy: a second lead id for the same phone gets its own deal on the same contact', async () => {
    graph['2002'] = graphLead('2002', '+39 333 123 4567');

    const res = await post(delivery('1001', '2002'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ok({ received: 2, ingested: 2 }));
    expect(h.db.counts()).toMatchObject({ lead_intakes: 2, contacts: 1, deals: 2 });
    const [first, second] = h.db.tables.deals;
    expect(first.contact_id).toBe(second.contact_id);
    expect(first.lead_intake_id).not.toBe(second.lead_intake_id);
  });
});
