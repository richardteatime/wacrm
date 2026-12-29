import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

// T5 slice 1: automatic pipeline deal for every ingested phone lead,
// observed through POST /api/leads/intake and the database effects.

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OTHER_ACCOUNT_ID = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const PIPELINE_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const STAGE_NEW_ID = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const STAGE_WON_ID = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
const SECRET = 'test-intake-secret-0123456789abcdef';

const h = vi.hoisted(() => ({
  db: null as unknown as FakeLeadDb,
  runAutomations: vi.fn(),
  sendWhatsApp: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => h.db.from(table) }),
}));
// Tripwires: intake dispatches only segment-tag automations and never
// calls the WhatsApp API directly.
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
  return POST(
    new Request('https://crm.test/api/leads/intake', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lead-secret': SECRET },
      body: JSON.stringify(body),
    })
  );
}

const lead = {
  leadgen_id: '1001',
  form_id: 'synthetic-form-ecommerce',
  form_name: 'Synthetic ecommerce A',
  campaign_name: 'Synthetic Campaign',
  field_data: [
    { name: 'full_name', values: ['Mario Finto'] },
    { name: 'phone_number', values: ['333 123 4567'] },
    { name: 'email', values: ['mario@example.test'] },
  ],
};

let fetchSpy: ReturnType<typeof vi.spyOn>;

function seedPipeline(db: FakeLeadDb) {
  db.tables.pipelines.push({ id: PIPELINE_ID, account_id: ACCOUNT_ID, name: 'Lead test' });
  db.tables.pipeline_stages.push(
    { id: STAGE_NEW_ID, pipeline_id: PIPELINE_ID, name: 'Nuovo', position: 0 },
    { id: STAGE_WON_ID, pipeline_id: PIPELINE_ID, name: 'vinto', position: 9 }
  );
}

beforeEach(() => {
  h.db = new FakeLeadDb({ accountId: ACCOUNT_ID, ownerId: OWNER_ID });
  seedPipeline(h.db);
  vi.stubEnv('LEAD_INTAKE_SECRET', SECRET);
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('LEAD_PIPELINE_ID', PIPELINE_ID);
  vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', STAGE_NEW_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  expect(h.db.tables.messages).toHaveLength(0);
  expect(h.sendWhatsApp).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const zeroWrites = {
  lead_intakes: 0,
  contacts: 0,
  tags: 0,
  contact_tags: 0,
  deals: 0,
  messages: 0,
};

describe('POST /api/leads/intake — pipeline mode off (T4 behavior)', () => {
  it('creates no deal and keeps the T4 response when both pipeline variables are absent', async () => {
    vi.stubEnv('LEAD_PIPELINE_ID', '');
    vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', '');

    const res = await post(lead);
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: h.db.tables.lead_intakes[0].id,
      contact_id: h.db.tables.contacts[0].id,
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
    });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, contact_tags: 2, deals: 0 });
  });
});

describe('POST /api/leads/intake — pipeline configuration fails closed', () => {
  it.each<[string, Record<string, string>]>([
    ['only the pipeline id is set', { LEAD_PIPELINE_STAGE_NEW_ID: '' }],
    ['only the stage id is set', { LEAD_PIPELINE_ID: '' }],
    ['the pipeline id is not a UUID', { LEAD_PIPELINE_ID: 'pipeline-1' }],
    ['the stage id is not a UUID', { LEAD_PIPELINE_STAGE_NEW_ID: 'nuovo' }],
  ])('returns 503 intake_not_configured with no writes when %s', async (_label, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);

    const res = await post(lead);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'intake_not_configured' });
    expect(h.db.counts()).toMatchObject(zeroWrites);
    expect(h.db.insertAttempts).toEqual([]);
  });

  it.each<[string, (db: FakeLeadDb) => void]>([
    ['the pipeline has no stages', (db) => {
      db.tables.pipeline_stages.length = 0;
    }],
    ['the pipeline belongs to another account', (db) => {
      db.tables.pipelines[0].account_id = OTHER_ACCOUNT_ID;
    }],
  ])('returns 500 server_error with no writes when %s', async (_label, mutate) => {
    mutate(h.db);

    const res = await post(lead);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'server_error' });
    expect(h.db.counts()).toMatchObject(zeroWrites);
    expect(h.db.insertAttempts).toEqual([]);
  });
});

describe('POST /api/leads/intake — automatic pipeline deal', () => {
  it('creates exactly one EUR deal in the configured Nuovo stage for a new phone lead', async () => {
    const res = await post(lead);
    const body = await res.json();

    expect(res.status).toBe(201);
    const intake = h.db.tables.lead_intakes[0];
    const contact = h.db.tables.contacts[0];
    const deal = h.db.tables.deals[0];
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: intake.id,
      contact_id: contact.id,
      deal_id: deal.id,
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
    });
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 1,
      contacts: 1,
      contact_tags: 2,
      deals: 1,
      messages: 0,
    });
    expect(deal).toMatchObject({
      account_id: ACCOUNT_ID,
      user_id: OWNER_ID,
      pipeline_id: PIPELINE_ID,
      stage_id: STAGE_NEW_ID,
      contact_id: contact.id,
      lead_intake_id: intake.id,
      title: 'Lead ecommerce · Mario Finto',
      value: 0,
      currency: 'EUR',
      status: 'open',
    });
  });

  it('uses the first stage left once somebody has deleted the configured one', async () => {
    h.db.tables.pipeline_stages.splice(0, 1, {
      id: '4d5e6f7a-8b9c-4d0e-8f2a-3b4c5d6e7f80',
      pipeline_id: PIPELINE_ID,
      name: 'Contattato',
      position: 1,
    });
    h.db.tables.pipeline_stages.reverse();

    expect((await post(lead)).status).toBe(201);

    expect(h.db.tables.deals).toEqual([
      expect.objectContaining({ stage_id: '4d5e6f7a-8b9c-4d0e-8f2a-3b4c5d6e7f80' }),
    ]);
  });

  it('titles a nameless lead with its phone number', async () => {
    const res = await post({
      ...lead,
      field_data: [{ name: 'phone_number', values: ['333 123 4567'] }],
    });

    expect(res.status).toBe(201);
    expect(h.db.tables.deals[0].title).toBe('Lead ecommerce · +393331234567');
  });

  it.each<[string, number]>([
    ['1500', 1500],
    ['2.500,50 €', 0],
    ['1250,50', 1250.5],
    ['€ 800', 800],
    ['1000-3000', 0],
    ['tanto', 0],
    ['12345678901', 0],
  ])('values the deal from the synthetic budget answer %j as %d EUR', async (budget, value) => {
    const res = await post({ ...lead, field_data: [...lead.field_data, { name: 'budget', values: [budget] }] });

    expect(res.status).toBe(201);
    expect(h.db.tables.deals[0]).toMatchObject({ value, currency: 'EUR' });
  });

  it('leaves every count unchanged on an exact retry', async () => {
    const first = await (await post(lead)).json();
    const before = h.db.counts();
    const attemptsBefore = h.db.insertAttempts.length;

    const res = await post(lead);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...first, duplicate: true });
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attemptsBefore);
  });

  it('creates one intake, contact and deal when two identical requests race', async () => {
    const [a, b] = await Promise.all([post(lead), post(lead)]);
    const bodies = [await a.json(), await b.json()];

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, contact_tags: 2, deals: 1 });
    expect(bodies[0].deal_id).toBe(h.db.tables.deals[0].id);
    expect(bodies[1].deal_id).toBe(h.db.tables.deals[0].id);
  });

  it('returns the concurrent winner deal when its own deal insert loses the unique race', async () => {
    let winnerId: unknown = null;
    h.db.beforeInsert = (table) => {
      if (table !== 'deals' || winnerId) return;
      const intake = h.db.tables.lead_intakes[0];
      winnerId = h.db.rawInsert('deals', {
        account_id: ACCOUNT_ID,
        user_id: OWNER_ID,
        pipeline_id: PIPELINE_ID,
        stage_id: STAGE_NEW_ID,
        contact_id: intake.contact_id,
        lead_intake_id: intake.id,
        title: 'Lead ecommerce · Mario Finto',
        value: 0,
        currency: 'EUR',
        status: 'open',
      }).id;
    };

    const res = await post(lead);
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.deal_id).toBe(winnerId);
    expect(h.db.tables.deals).toHaveLength(1);
  });

  it('self-heals a stored intake whose deal write failed, then stays idempotent', async () => {
    h.db.failInserts.deals = 1;

    const failed = await post(lead);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ ok: false, error: 'server_error' });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 0 });

    const healed = await post(lead);
    const body = await healed.json();
    expect(healed.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      duplicate: true,
      intake_id: h.db.tables.lead_intakes[0].id,
      deal_id: h.db.tables.deals[0].id,
    });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1, deals: 1 });
    expect(h.db.tables.deals[0]).toMatchObject({
      lead_intake_id: h.db.tables.lead_intakes[0].id,
      stage_id: STAGE_NEW_ID,
      title: 'Lead ecommerce · Mario Finto',
    });

    const before = h.db.counts();
    const attemptsBefore = h.db.insertAttempts.length;
    const again = await post(lead);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(body);
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attemptsBefore);
  });

  it('dispatches tag_added only for the segment tag of a new intake', async () => {
    const res = await post(lead);

    expect(res.status).toBe(201);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    const call = h.runAutomations.mock.calls[0][0];
    expect(call.accountId).toBe(ACCOUNT_ID);
    expect(call.triggerType).toBe('tag_added');
    expect(call.contactId).toBe(h.db.tables.contacts[0].id);
    expect(call.context.tag_id).toBe(
      h.db.tables.tags.find((t) => t.name === 'segment:ecommerce')?.id
    );
    expect(call.context.tag_id).toBeDefined();
    expect(h.db.counts()).toMatchObject({ messages: 0 });
  });

  it('does not dispatch again on an exact retry', async () => {
    await post(lead);
    h.runAutomations.mockClear();
    const before = h.db.counts();

    const res = await post(lead);

    expect(res.status).toBe(200);
    expect(h.runAutomations).not.toHaveBeenCalled();
    expect(h.db.counts()).toEqual(before);
  });

  it('dispatches nothing for an email-only lead', async () => {
    const res = await post({
      leadgen_id: '5005',
      form_id: 'synthetic-form-ecommerce',
      field_data: [{ name: 'email', values: ['solo@example.test'] }],
    });

    expect(res.status).toBe(201);
    expect(h.runAutomations).not.toHaveBeenCalled();
  });

  it('policy: a new lead id for an existing phone adds a second deal on the same contact', async () => {
    const first = await (await post(lead)).json();

    const res = await post({
      leadgen_id: '3003',
      form_id: 'synthetic-form-scale',
      field_data: [
        { name: 'phone_number', values: ['+39 333 123 4567'] },
        { name: 'punto_di_partenza', values: ['negozio_esistente_poche_vendite'] },
      ],
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.contact_id).toBe(first.contact_id);
    expect(body.deal_id).not.toBe(first.deal_id);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 2, contacts: 1, deals: 2 });
    const deals = h.db.tables.deals;
    expect(deals.map((d) => d.contact_id)).toEqual([first.contact_id, first.contact_id]);
    expect(deals.map((d) => d.lead_intake_id)).toEqual([first.intake_id, body.intake_id]);
    expect(deals[1]).toMatchObject({ title: 'Lead scale · +393331234567', stage_id: STAGE_NEW_ID });
    // The existing contact keeps its name and email.
    expect(h.db.tables.contacts[0]).toMatchObject({ name: 'Mario Finto', email: 'mario@example.test' });
  });

  it('records an email-only lead without a contact or deal', async () => {
    const res = await post({
      leadgen_id: '4004',
      form_id: 'synthetic-form-ecommerce',
      field_data: [{ name: 'email', values: ['solo@example.test'] }],
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ contact_id: null, deal_id: null });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 0, deals: 0 });
  });
});
