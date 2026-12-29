import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import { remindAboutClients } from './alerts';
import { planPayments } from './payments';
import { aClient, CONTACT, held } from './testing/samples';

let db: FakeLeadDb;
const run = (at: string) =>
  remindAboutClients(db as unknown as SupabaseClient, new Date(at));
const client = () => db.tables.clients[0];
const told = () =>
  db.tables.notifications.map(({ type, body }) => `${type}: ${body}`);

/** Everything was there on the 4th: ten days, up to the 14th. */
beforeEach(() => {
  sendPushToUsers.mockReset();
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('profiles', {
    account_id: 'acc',
    user_id: 'owner',
    account_role: 'owner',
  });
  db.rawInsert('clients', {
    ...aClient({
      accesses: { Shopify: '2026-12-02', Domain: '2026-12-04' },
    }),
    account: { time_zone: 'Europe/Rome' },
    offer: { currency: 'EUR', vat_rate: '22.00' },
    calls: [held(1, '2026-12-03')],
    payments: [],
  });
});

describe('remindAboutClients', () => {
  it('says once that a delivery is near, then that it is late', async () => {
    await expect(run('2026-12-11T12:00:00Z')).resolves.toBe(0);
    await expect(run('2026-12-12T12:00:00Z')).resolves.toBe(1);
    await expect(run('2026-12-12T12:01:00Z')).resolves.toBe(0);
    await expect(run('2026-12-14T12:00:00Z')).resolves.toBe(0);
    await expect(run('2026-12-15T12:00:00Z')).resolves.toBe(1);
    await expect(run('2026-12-16T12:00:00Z')).resolves.toBe(0);
    expect(told()).toEqual([
      'delivery_due: Marta · Shop online · December 14, 2026',
      'delivery_late: Marta · Shop online · December 14, 2026',
    ]);
    expect(db.tables.notifications[0]).toMatchObject({
      user_id: 'owner',
      client_id: client().id,
      contact_id: CONTACT,
    });
  });

  it('starts again when the deadline moves', async () => {
    await run('2026-12-15T12:00:00Z');
    client().delay_days = 3;
    await expect(run('2026-12-15T12:01:00Z')).resolves.toBe(1);
    expect(told()[1]).toContain(
      'delivery_due: Marta · Shop online · December 17'
    );
  });

  it('lets people sleep', async () => {
    // Half past eight in Rome.
    await expect(run('2026-12-15T07:30:00Z')).resolves.toBe(0);
    await expect(run('2026-12-15T08:00:00Z')).resolves.toBe(1);
  });

  it('says which instalments nobody has paid, VAT included', async () => {
    client().delivered_on = '2026-12-10';
    client().payments = planPayments(300_000, 3, '2026-11-10').map((one) => ({
      ...one,
      paid_on: null,
    }));
    // The first two are late, the second since yesterday.
    await expect(run('2026-12-11T12:00:00Z')).resolves.toBe(2);
    expect(told()).toEqual([
      'payment_late: Marta · €1,220 · November 10, 2026',
      'payment_late: Marta · €1,220 · December 10, 2026',
    ]);
    await expect(run('2026-12-12T12:00:00Z')).resolves.toBe(0);
  });

  it('has nothing to say about who has stopped', async () => {
    client().status = 'paused';
    await expect(run('2026-12-15T12:00:00Z')).resolves.toBe(0);
  });

  it('leaves to another run what it is already saying', async () => {
    const from = db.from.bind(db);
    // The other one is there between our reading and our writing.
    vi.spyOn(db, 'from').mockImplementation((table) => {
      const query = from(table);
      const update = query.update.bind(query);
      query.update = (values) => {
        if (table === 'clients') client().alerts = ['delivery_late:2026-12-14'];
        return update(values);
      };
      return query;
    });
    await expect(run('2026-12-15T12:00:00Z')).resolves.toBe(0);
    expect(told()).toEqual([]);
  });
});
