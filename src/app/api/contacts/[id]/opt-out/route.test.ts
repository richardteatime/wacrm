import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({ db: null as unknown, requireRole: vi.fn() }));
vi.mock('@/lib/auth/account', () => ({
  requireRole: h.requireRole,
  toErrorResponse: () => Response.json({}, { status: 500 }),
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(),
}));

import { DELETE, POST } from './route';

const CONTACT = '11111111-1111-4111-8111-111111111111';
const TAG = '22222222-2222-4222-8222-222222222222';
const OTHER_TAG = '33333333-3333-4333-8333-333333333333';
let db: FakeLeadDb;
const contact = () => db.tables.contacts[0];

const call = (method: typeof POST, id = CONTACT) =>
  method(new Request('http://localhost'), { params: Promise.resolve({ id }) });

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  h.db = db;
  h.requireRole.mockReset();
  h.requireRole.mockResolvedValue({
    supabase: db,
    accountId: 'acc',
    userId: 'user',
  });
  db.rawInsert('contacts', {
    id: CONTACT,
    account_id: 'acc',
    phone: '39333',
    opted_out_at: null,
    opted_out_via: null,
  });
  db.rawInsert('flow_runs', {
    account_id: 'acc',
    contact_id: CONTACT,
    status: 'active',
  });
});

describe('/api/contacts/[id]/opt-out', () => {
  it('marks a contact by hand and ends the flow they were in', async () => {
    const res = await call(POST);
    expect(h.requireRole).toHaveBeenCalledWith('agent');
    expect(await res.json()).toMatchObject({ opted_out_via: 'team' });
    expect(contact().opted_out_at).toEqual(expect.any(String));
    expect(db.tables.flow_runs[0].status).toBe('cancelled');
  });

  it('does not rewrite how we knew', async () => {
    Object.assign(contact(), {
      opted_out_at: '2026-12-01T10:00:00.000Z',
      opted_out_via: 'message',
    });
    await call(POST);
    expect(contact().opted_out_via).toBe('message');
  });

  it('lifts the mark, and the tag that said the same', async () => {
    Object.assign(contact(), {
      opted_out_at: '2026-12-01T10:00:00.000Z',
      opted_out_via: 'ai',
    });
    db.rawInsert('tags', {
      id: TAG,
      account_id: 'acc',
      name: 'lead:opted-out',
    });
    db.rawInsert('tags', { id: OTHER_TAG, account_id: 'acc', name: 'vip' });
    for (const tag_id of [TAG, OTHER_TAG]) {
      db.rawInsert('contact_tags', { contact_id: CONTACT, tag_id });
    }

    const res = await call(DELETE);
    expect(await res.json()).toMatchObject({
      opted_out_at: null,
      opted_out_via: null,
    });
    expect(db.tables.contact_tags.map((row) => row.tag_id)).toEqual([
      OTHER_TAG,
    ]);
  });

  it('answers 404 for a contact that is not there', async () => {
    const missing = '44444444-4444-4444-8444-444444444444';
    for (const method of [POST, DELETE]) {
      expect((await call(method, missing)).status).toBe(404);
      expect((await call(method, 'not-a-uuid')).status).toBe(404);
    }
  });

  it('changes nothing for who may only look', async () => {
    h.requireRole.mockRejectedValue(new Error('forbidden'));
    expect((await call(POST)).status).toBe(500);
    expect(contact().opted_out_at).toBeNull();
  });
});
