import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, expect, it } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { hasOffer } from './after-the-call';
import { aClient, anOffer, CONTACT } from './testing/samples';

let db: FakeLeadDb;
const asks = (accountId = 'acc') =>
  hasOffer(db as unknown as SupabaseClient, accountId, CONTACT);

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
});

it('counts an offer from when it is sent until it is withdrawn', async () => {
  await expect(asks()).resolves.toBe(false);
  const offer = db.rawInsert('offers', { ...anOffer({ sent_at: null }) });
  await expect(asks()).resolves.toBe(false);
  offer.sent_at = '2026-12-28T10:00:00.000Z';
  await expect(asks()).resolves.toBe(true);
  await expect(asks('other')).resolves.toBe(false);
  offer.withdrawn_at = '2026-12-29T10:00:00.000Z';
  await expect(asks()).resolves.toBe(false);
});

it('counts whoever has bought', async () => {
  db.rawInsert('clients', { ...aClient() });
  await expect(asks()).resolves.toBe(true);
});
