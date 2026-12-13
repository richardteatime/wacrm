import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for the service-role Supabase client. It implements
// only the query shapes the intake path uses and enforces the same
// UNIQUE constraints as the real schema (contacts account+phone,
// contact_tags contact+tag, lead_intakes account+external id), so the
// assertions below observe database effects, not mock call counts.

type Row = Record<string, unknown>;

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const SECRET = 'test-intake-secret-0123456789abcdef';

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
  };
  /** Every insert attempt, successful or rejected. */
  insertAttempts: string[] = [];
  /** Optional hook run before an insert into a table is applied. */
  beforeInsert: ((table: string) => void) | null = null;

  from(table: string) {
    if (!(table in this.tables)) throw new Error(`unexpected table ${table}`);
    return new FakeQuery(this, table);
  }

  counts() {
    return Object.fromEntries(
      Object.entries(this.tables).map(([k, v]) => [k, v.length])
    );
  }

  rawInsert(table: string, row: Row): Row {
    const full: Row = {
      id: randomUUID(),
      created_at: new Date().toISOString(),
      ...row,
    };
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
    this.db.beforeInsert?.(this.table);
    const keys = UNIQUE_KEYS[this.table];
    if (keys) {
      const existing = this.db.tables[this.table];
      for (const row of rows) {
        const candidate =
          this.table === 'contacts'
            ? { ...row, phone_normalized: String(row.phone ?? '').replace(/\D/g, '') }
            : row;
        if (existing.some((e) => keys.every((k) => e[k] === candidate[k]))) {
          return {
            data: null,
            error: { code: '23505', message: `duplicate key on ${this.table}` },
          };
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

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (table: string) => h.db.from(table) }),
}));

import { POST } from './route';

function post(body: unknown, headers: Record<string, string> = { 'x-lead-secret': SECRET }) {
  return POST(
    new Request('https://crm.test/api/leads/intake', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
}

const graphPayload = {
  leadgen_id: '1001',
  form_id: 'synthetic-form-ecommerce',
  form_name: 'Synthetic ecommerce A',
  page_id: 'page-1',
  campaign_id: 'cmp-1',
  campaign_name: 'Synthetic Campaign',
  adset_id: 'as-1',
  adset_name: 'Synthetic Adset',
  ad_id: 'ad-1',
  ad_name: 'Synthetic Ad',
  platform: 'fb',
  created_time: '2026-01-15T10:00:00+0000',
  field_data: [
    { name: 'full_name', values: ['Mario Finto'] },
    { name: 'phone_number', values: ['333 123 4567'] },
    { name: 'email', values: ['mario@example.test'] },
    { name: 'obiettivo', values: ['primo_negozio'] },
    { name: 'punto_di_partenza', values: ['da_zero'] },
  ],
};

const answersPayload = {
  leadgen_id: '2002',
  form_id: 'synthetic-form-scale',
  form_name: 'Synthetic scale B',
  campaign_name: 'Synthetic Scale Campaign',
  adset_name: 'Scale Adset',
  ad_name: 'Scale Ad',
  answers: [
    { question: 'Full Name', answer: 'Lucia Finta' },
    { question: 'Phone Number', answer: '+39 347 000 1111' },
    { question: 'Email', answer: 'lucia@example.test' },
    { question: 'Punto di partenza', answer: 'negozio_esistente_poche_vendite' },
  ],
};

const flatPayload = {
  form_id: 'synthetic-form-sito',
  form_name: 'Synthetic sito C',
  campaign_name: 'Synthetic Sito Campaign',
  ad_name: 'Sito Ad',
  full_name: 'Paolo Fittizio',
  telefono: '0039 320 555 6666',
  email: 'paolo@example.test',
  obiettivo: 'sito_vetrina',
  budget: '1000-3000',
};

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.db = new FakeDb();
  vi.stubEnv('LEAD_INTAKE_SECRET', SECRET);
  vi.stubEnv('LEAD_INTAKE_ACCOUNT_ID', ACCOUNT_ID);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase.invalid');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test');
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function contactTagNames(contactId: unknown): string[] {
  return h.db.tables.contact_tags
    .filter((ct) => ct.contact_id === contactId)
    .map((ct) => h.db.tables.tags.find((t) => t.id === ct.tag_id)?.name as string)
    .sort();
}

describe('POST /api/leads/intake — payload shapes', () => {
  it('accepts a Graph field_data lead, creating one intake, one contact and form tags', async () => {
    const res = await post(graphPayload);
    const body = await res.json();

    expect(res.status).toBe(201);
    const intake = h.db.tables.lead_intakes[0];
    const contact = h.db.tables.contacts[0];
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: intake.id,
      contact_id: contact.id,
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
    });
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
      user_id: OWNER_ID,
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
      form_name: 'Synthetic ecommerce A',
      page_id: 'page-1',
      campaign_id: 'cmp-1',
      campaign_name: 'Synthetic Campaign',
      adset_id: 'as-1',
      adset_name: 'Synthetic Adset',
      ad_id: 'ad-1',
      ad_name: 'Synthetic Ad',
      platform: 'fb',
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
      phone: '393331234567',
      email: 'mario@example.test',
      name: 'Mario Finto',
      lead_created_at: '2026-01-15T10:00:00.000Z',
      answers: {
        full_name: 'Mario Finto',
        phone_number: '333 123 4567',
        email: 'mario@example.test',
        obiettivo: 'primo_negozio',
        punto_di_partenza: 'da_zero',
      },
      raw_payload: graphPayload,
    });
    expect(contactTagNames(contact.id)).toEqual(['form:ecommerce-a', 'segment:ecommerce']);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts a Make answers[] lead and routes form B by answer to the scale segment', async () => {
    const res = await post(answersPayload);
    const body = await res.json();

    expect(res.status).toBe(201);
    const intake = h.db.tables.lead_intakes[0];
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: intake.id,
      contact_id: h.db.tables.contacts[0].id,
      segment: 'scale',
      tags: ['form:scale-b', 'segment:scale'],
    });
    expect(h.db.tables.contacts[0]).toMatchObject({
      phone: '393470001111',
      name: 'Lucia Finta',
    });
    expect(intake).toMatchObject({
      external_id: '2002',
      campaign_name: 'Synthetic Scale Campaign',
      adset_name: 'Scale Adset',
      ad_name: 'Scale Ad',
      answers: {
        full_name: 'Lucia Finta',
        phone_number: '+39 347 000 1111',
        email: 'lucia@example.test',
        punto_di_partenza: 'negozio_esistente_poche_vendite',
      },
    });
    expect(contactTagNames(intake.contact_id)).toEqual(['form:scale-b', 'segment:scale']);
  });

  it('keeps form B on its default segment when the routing answer differs', async () => {
    const res = await post({
      ...answersPayload,
      answers: [
        { question: 'Phone Number', answer: '+39 347 000 1111' },
        { question: 'Punto di partenza', answer: 'da_zero' },
      ],
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.segment).toBe('ecommerce');
    expect(body.tags).toEqual(['form:scale-b', 'segment:ecommerce']);
  });

  it('accepts flat Make fields and derives a deterministic content id when no lead id is sent', async () => {
    const res = await post(flatPayload);
    const body = await res.json();

    expect(res.status).toBe(201);
    const intake = h.db.tables.lead_intakes[0];
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: intake.id,
      contact_id: h.db.tables.contacts[0].id,
      segment: 'sito',
      tags: ['form:sito-c', 'segment:sito'],
    });
    expect(intake.external_id).toMatch(/^content:[0-9a-f]{64}$/);
    expect(intake).toMatchObject({
      external_id_kind: 'content_hash',
      form_id: 'synthetic-form-sito',
      campaign_name: 'Synthetic Sito Campaign',
      ad_name: 'Sito Ad',
      phone: '393205556666',
      answers: {
        full_name: 'Paolo Fittizio',
        telefono: '0039 320 555 6666',
        email: 'paolo@example.test',
        obiettivo: 'sito_vetrina',
        budget: '1000-3000',
      },
    });

    const before = h.db.counts();
    const retry = await post(flatPayload);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ...body, duplicate: true });
    expect(h.db.counts()).toEqual(before);
  });

  it('routes an unknown form to the unrouted segment with only a segment tag', async () => {
    const res = await post({ ...graphPayload, form_id: 'other-form', leadgen_id: '9' });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.segment).toBe('unrouted');
    expect(body.tags).toEqual(['segment:unrouted']);
  });
});

describe('POST /api/leads/intake — idempotency and deduplication', () => {
  it('returns the existing result for a duplicate retry with no new writes', async () => {
    const first = await (await post(graphPayload)).json();
    const before = h.db.counts();
    const attemptsBefore = h.db.insertAttempts.length;

    const res = await post(graphPayload);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...first, duplicate: true });
    expect(h.db.counts()).toEqual(before);
    expect(h.db.insertAttempts.length).toBe(attemptsBefore);
  });

  it('relies on the database unique key when a concurrent request wins the insert', async () => {
    let winnerId: unknown = null;
    h.db.beforeInsert = (table) => {
      if (table !== 'lead_intakes' || winnerId) return;
      const winner = h.db.rawInsert('lead_intakes', {
        account_id: ACCOUNT_ID,
        contact_id: h.db.tables.contacts[0].id,
        external_id: '1001',
        external_id_kind: 'meta_lead_id',
        segment: 'ecommerce',
        tags: ['form:ecommerce-a', 'segment:ecommerce'],
      });
      winnerId = winner.id;
    };

    const res = await post(graphPayload);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      duplicate: true,
      intake_id: winnerId,
      contact_id: h.db.tables.contacts[0].id,
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
    });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 1 });
  });

  it('links a new Meta lead for the same phone to the existing contact as a second intake', async () => {
    const first = await (await post(graphPayload)).json();

    const res = await post({
      ...answersPayload,
      leadgen_id: '3003',
      answers: [
        { question: 'Phone Number', answer: '0039 333 1234567' },
        { question: 'Punto di partenza', answer: 'negozio_esistente_poche_vendite' },
      ],
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body).toMatchObject({ duplicate: false, contact_id: first.contact_id, segment: 'scale' });
    expect(body.intake_id).not.toBe(first.intake_id);
    expect(h.db.counts()).toMatchObject({ lead_intakes: 2, contacts: 1, deals: 0, messages: 0 });
    expect(contactTagNames(first.contact_id)).toEqual([
      'form:ecommerce-a',
      'form:scale-b',
      'segment:ecommerce',
      'segment:scale',
    ]);
  });

  it('links to a contact that already exists in the account without changing it', async () => {
    const existing = h.db.rawInsert('contacts', {
      account_id: ACCOUNT_ID,
      user_id: OWNER_ID,
      phone: '393331234567',
      name: 'Existing Name',
      email: null,
    });

    const res = await post(graphPayload);
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.contact_id).toBe(existing.id);
    expect(h.db.tables.contacts).toHaveLength(1);
    expect(h.db.tables.contacts[0]).toMatchObject({ name: 'Existing Name', email: null });
  });

  it('records an email-only lead without creating a contact or tags', async () => {
    const res = await post({
      leadgen_id: '4004',
      form_id: 'synthetic-form-ecommerce',
      field_data: [{ name: 'email', values: ['solo@example.test'] }],
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body).toEqual({
      ok: true,
      duplicate: false,
      intake_id: h.db.tables.lead_intakes[0].id,
      contact_id: null,
      segment: 'ecommerce',
      tags: ['form:ecommerce-a', 'segment:ecommerce'],
    });
    expect(h.db.counts()).toMatchObject({ lead_intakes: 1, contacts: 0, tags: 0, contact_tags: 0 });
  });
});

describe('POST /api/leads/intake — authentication and validation', () => {
  const zero = {
    lead_intakes: 0,
    contacts: 0,
    tags: 0,
    contact_tags: 0,
    deals: 0,
    messages: 0,
  };

  it('rejects a wrong secret with 401 and writes nothing', async () => {
    const res = await post(graphPayload, { 'x-lead-secret': `${SECRET}x` });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'unauthorized' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('rejects a missing secret with 401', async () => {
    const res = await post(graphPayload, {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: 'unauthorized' });
  });

  it('accepts the secret as a Bearer token', async () => {
    const res = await post(graphPayload, { authorization: `Bearer ${SECRET}` });
    expect(res.status).toBe(201);
  });

  it.each<[string, Record<string, string>]>([
    ['secret missing', { LEAD_INTAKE_SECRET: '' }],
    ['secret too short', { LEAD_INTAKE_SECRET: 'short' }],
    ['account id missing', { LEAD_INTAKE_ACCOUNT_ID: '' }],
    ['account id invalid', { LEAD_INTAKE_ACCOUNT_ID: 'not-a-uuid' }],
  ])('fails closed with 503 when %s', async (_label, env) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const presented = env.LEAD_INTAKE_SECRET ?? SECRET;
    const res = await post(graphPayload, { 'x-lead-secret': presented });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: 'intake_not_configured' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it.each([
    ['malformed JSON', '{not json'],
    ['a JSON array', '[1,2]'],
  ])('rejects %s with 400', async (_label, raw) => {
    const res = await post(raw);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_body' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('rejects an oversized body with 413', async () => {
    const res = await post({ ...graphPayload, padding: 'x'.repeat(70 * 1024) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: 'payload_too_large' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('rejects a lead with neither phone nor email with 422', async () => {
    const res = await post({
      leadgen_id: '5005',
      form_id: 'synthetic-form-ecommerce',
      field_data: [{ name: 'full_name', values: ['Nessun Contatto'] }],
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: 'missing_contact' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('rejects an unusable phone without email with 422', async () => {
    const res = await post({
      leadgen_id: '6006',
      form_id: 'synthetic-form-ecommerce',
      field_data: [{ name: 'phone_number', values: ['12ab'] }],
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: 'invalid_phone' });
    expect(h.db.counts()).toMatchObject(zero);
  });

  it('returns 500 without recording the intake when the account owner cannot be resolved', async () => {
    h.db.tables.accounts = [];
    const res = await post(graphPayload);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'server_error' });
    expect(h.db.tables.lead_intakes).toHaveLength(0);
  });
});
