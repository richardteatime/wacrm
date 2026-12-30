import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { __resetRateLimitForTests } from '@/lib/rate-limit';

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const PIPELINE_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const STAGE_NEW_ID = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const SITE = 'https://ecomvendiora.it';
const NOW = new Date('2026-12-30T15:00:00.000Z');

const h = vi.hoisted(() => ({
  db: null as unknown as FakeLeadDb,
  runAutomations: vi.fn(),
  push: vi.fn(async () => {}),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => h.db.from(table) }),
}));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomations,
}));
vi.mock('@/lib/push/send', () => ({ sendPushToUsers: h.push }));

import { normalizeLeadPayload } from '@/lib/leads/intake';
import { ingestLead } from '@/lib/leads/ingest';
import { OPTIONS, POST } from './route';

const form = {
  form: 'Landing Prova',
  name: 'Mario Finto',
  phone: '333 123 4567',
  email: 'Mario@example.test',
  answers: [
    {
      question: 'Qual è il tuo obiettivo principale?',
      answer: 'Creare una seconda entrata',
    },
    { question: 'Da dove parti?', answer: "Ho un'idea di prodotto" },
  ],
  campaign: 'Campagna finta',
  ad: 'Annuncio finto',
  consent: true,
  website: '',
};

function call(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request('https://crm.test/api/leads/site', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: SITE, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
}

/** The same person, a moment before, through the form of an ad. */
function fromAd(answers: Record<string, string> = {}) {
  return ingestLead(
    h.db as never,
    ACCOUNT_ID,
    normalizeLeadPayload({
      leadgen_id: '1001',
      form_id: '1215680477458510',
      full_name: 'Mario F.',
      phone_number: '+393331234567',
      ...answers,
    }),
    { pipelineId: PIPELINE_ID, stageId: STAGE_NEW_ID }
  );
}

const tags = () =>
  h.db.tables.contact_tags.map(
    (l) => h.db.tables.tags.find((t) => t.id === l.tag_id)?.name
  );

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  __resetRateLimitForTests();
  h.runAutomations.mockReset();
  h.push.mockClear();
  h.db = new FakeLeadDb({ accountId: ACCOUNT_ID, ownerId: 'owner' });
  h.db.tables.pipelines.push({
    id: PIPELINE_ID,
    account_id: ACCOUNT_ID,
    name: 'Vendite',
  });
  h.db.tables.pipeline_stages.push({
    id: STAGE_NEW_ID,
    pipeline_id: PIPELINE_ID,
    name: 'Nuovo lead',
    position: 0,
  });
  h.db.rawInsert('profiles', {
    account_id: ACCOUNT_ID,
    user_id: 'owner',
    account_role: 'owner',
  });
  vi.stubEnv('LEAD_SITE_ORIGINS', `https://acme.test/, ${SITE}`);
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('LEAD_PIPELINE_ID', PIPELINE_ID);
  vi.stubEnv('LEAD_PIPELINE_STAGE_NEW_ID', STAGE_NEW_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/leads/site: a new person', () => {
  it('becomes a contact with a deal, the answers under their own questions, and an alert', async () => {
    const res = await call(form);

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, duplicate: false });
    expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(h.db.tables.contacts).toMatchObject([
      {
        phone: '393331234567',
        name: 'Mario Finto',
        email: 'mario@example.test',
      },
    ]);
    expect(h.db.tables.deals).toMatchObject([
      {
        title: 'Lead ecommerce · Mario Finto',
        stage_id: STAGE_NEW_ID,
        status: 'open',
      },
    ]);
    expect(tags()).toEqual(['form:site', 'segment:ecommerce']);
    expect(h.db.tables.lead_intakes).toMatchObject([
      {
        form_id: 'ecomvendiora.it',
        form_name: 'Landing Prova',
        campaign_name: 'Campagna finta',
        ad_name: 'Annuncio finto',
        segment: 'ecommerce',
        answers: {
          full_name: 'Mario Finto',
          phone_number: '333 123 4567',
          email: 'Mario@example.test',
          qual_e_il_tuo_obiettivo_principale: 'Creare una seconda entrata',
          da_dove_parti: "Ho un'idea di prodotto",
        },
        raw_payload: { consent: true, answers: form.answers },
      },
    ]);
    expect(h.db.tables.notifications).toMatchObject([
      { type: 'lead_received', user_id: 'owner' },
    ]);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ question: 'Da dove parti?', answer: 'Ho già uno store ma vendo poco' }],
    [
      {
        question: 'Qual è il tuo obiettivo principale?',
        answer: 'Aumentare le vendite di uno store esistente',
      },
    ],
  ])(
    'who has a store already goes with those who scale: %o',
    async (answer) => {
      await call({ ...form, answers: [answer] });
      expect(h.db.tables.lead_intakes).toMatchObject([{ segment: 'scale' }]);
    }
  );

  it('counts a double click once, and another day as asking again', async () => {
    await call(form);
    const again = await call(form);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 1,
      deals: 1,
      notifications: 1,
    });

    vi.setSystemTime(new Date('2027-01-02T09:00:00.000Z'));
    expect((await call(form)).status).toBe(201);
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 2,
      contacts: 1,
      deals: 1,
    });
    // Days later it is news again.
    expect(h.db.counts().notifications).toBe(2);
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/leads/site: somebody who came from an ad', () => {
  it('stays one lead: same contact and deal, no second welcome or alert', async () => {
    const ad = await fromAd();
    h.runAutomations.mockReset();

    // On the site they say they have a store: another segment.
    const res = await call({
      ...form,
      answers: [
        {
          question: 'Da dove parti?',
          answer: 'Ho già uno store ma vendo poco',
        },
      ],
    });

    expect(res.status).toBe(201);
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 2,
      contacts: 1,
      deals: 1,
      notifications: 1,
    });
    expect(h.db.tables.deals[0].lead_intake_id).toBe(ad.intakeId);
    expect(tags()).toEqual([
      'form:vendiora-v1',
      'segment:ecommerce',
      'form:site',
    ]);
    expect(h.runAutomations).not.toHaveBeenCalled();
    expect(h.db.tables.lead_intakes[1]).toMatchObject({
      contact_id: ad.contactId,
      segment: 'scale',
      tags: ['form:site'],
    });
    // A retry adds nothing either.
    await call({
      ...form,
      answers: [
        {
          question: 'Da dove parti?',
          answer: 'Ho già uno store ma vendo poco',
        },
      ],
    });
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 2,
      deals: 1,
      notifications: 1,
    });
  });

  it('is recognised by the email when the number is another', async () => {
    const ad = await fromAd({ email: 'mario@example.test' });
    await call({ ...form, phone: '347 765 4321' });
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 2,
      contacts: 1,
      deals: 1,
    });
    // The number they typed is on the form, for whoever has to call.
    expect(h.db.tables.lead_intakes[1]).toMatchObject({
      contact_id: ad.contactId,
      phone: '393477654321',
    });
    expect(h.db.tables.contacts[0].phone).toBe('393331234567');
  });

  it('starts over when the deal they had is closed', async () => {
    await fromAd();
    h.db.tables.deals[0].status = 'lost';
    await call(form);
    expect(h.db.tables.deals.map((d) => d.status)).toEqual(['lost', 'open']);
    expect(h.db.counts().notifications).toBe(2);
  });
});

describe('POST /api/leads/site: what it refuses', () => {
  const nothing = { lead_intakes: 0, contacts: 0, deals: 0, notifications: 0 };

  it.each([
    'https://evil.test',
    'http://ecomvendiora.it',
    'https://ecomvendiora.it.evil.test',
    'null',
    '',
  ])('a page of %j', async (origin) => {
    const res = await call(form, { origin });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(h.db.counts()).toMatchObject(nothing);
  });

  it('everybody, until a site is named', async () => {
    vi.stubEnv('LEAD_SITE_ORIGINS', '');
    expect((await call(form)).status).toBe(403);
    expect((await call(form, { origin: '' })).status).toBe(403);
  });

  it('a form filled in by a script, without telling it', async () => {
    const res = await call({ ...form, website: 'https://spam.test' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, duplicate: false });
    expect(h.db.counts()).toMatchObject(nothing);
  });

  it.each([
    ['no consent', { ...form, consent: 'yes' }, 422, 'missing_consent'],
    [
      'no way to reach them',
      { ...form, phone: '', email: '' },
      422,
      'missing_contact',
    ],
    [
      'an unusable number alone',
      { ...form, phone: '12', email: '' },
      422,
      'invalid_phone',
    ],
    ['no JSON', 'nome=Mario', 400, 'invalid_body'],
    ['a list', [], 400, 'invalid_body'],
    [
      'too much',
      { ...form, name: 'x'.repeat(21_000) },
      413,
      'payload_too_large',
    ],
  ])('%s', async (_what, body, status, error) => {
    const res = await call(body);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ ok: false, error });
    // The page must be able to read why.
    expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(h.db.counts()).toMatchObject(nothing);
  });

  it('a page that passes for a form of Meta or picks its own lead id', async () => {
    await call({
      ...form,
      id: '1001',
      leadgen_id: '1001',
      form_id: 'synthetic-form-sito',
      lead_score: 90,
    });
    const [intake] = h.db.tables.lead_intakes;
    expect(intake).toMatchObject({
      form_id: 'ecomvendiora.it',
      external_id_kind: 'content_hash',
    });
    expect(intake.external_id).toMatch(/^content:[0-9a-f]{64}:2026-12-30$/);
    expect(intake.answers).not.toHaveProperty('lead_score');
  });

  it('the eleventh form in ten minutes from one address', async () => {
    const from = (ip: string) => call(form, { 'x-real-ip': ip });
    for (let i = 0; i < 10; i++)
      expect((await from('198.51.100.1')).status).toBeLessThan(300);
    const res = await from('198.51.100.1');
    expect(res.status).toBe(429);
    expect(res.headers.get('access-control-allow-origin')).toBe(SITE);
    expect((await from('198.51.100.2')).status).toBeLessThan(300);
  });

  it('a wrong configuration, before anything is written', async () => {
    vi.stubEnv('LEAD_PIPELINE_ID', 'not-a-uuid');
    expect((await call(form)).status).toBe(503);
    expect(h.db.counts()).toMatchObject(nothing);
  });

  it('answers 500 without the lead in the log when it cannot be saved', async () => {
    h.db.failInserts.lead_intakes = 1;
    expect((await call(form)).status).toBe(500);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(
      /Mario|333/
    );
    // The same click again saves it.
    expect((await call(form)).status).toBe(201);
    expect(h.db.counts()).toMatchObject({
      lead_intakes: 1,
      contacts: 1,
      deals: 1,
    });
  });
});

describe('OPTIONS /api/leads/site', () => {
  const ask = (origin: string) =>
    OPTIONS(
      new Request('https://crm.test/api/leads/site', {
        method: 'OPTIONS',
        headers: { origin },
      })
    );

  it('lets in the sites it knows and nobody else', () => {
    const ours = ask(SITE);
    expect(ours.status).toBe(204);
    expect(ours.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(ours.headers.get('access-control-allow-headers')).toBe(
      'content-type'
    );
    expect(ours.headers.get('vary')).toBe('Origin');

    const other = ask('https://evil.test');
    expect(other.status).toBe(403);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
