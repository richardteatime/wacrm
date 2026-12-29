import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

// Packages, offers and clients: who may do what, and what the routes say.
// What they write is tested next to `src/lib/sales`.

const h = vi.hoisted(() => ({ db: null as unknown, requireRole: vi.fn() }));
vi.mock('@/lib/auth/account', async (original) => ({
  ...(await original<typeof import('@/lib/auth/account')>()),
  requireRole: h.requireRole,
}));
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }));
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: vi.fn(),
}));

import { ForbiddenError } from '@/lib/auth/account';
import {
  aClient,
  anOffer,
  aPackage,
  CLIENT,
  NOBODY,
  OFFER,
  PACKAGE,
  SETTINGS,
} from '@/lib/sales/testing/samples';
import * as calls from './clients/[id]/calls/[number]/route';
import * as client from './clients/[id]/route';
import * as payments from './clients/[id]/payments/[number]/route';
import * as offer from './offers/[id]/route';
import * as paid from './offers/[id]/paid/route';
import * as offers from './offers/route';
import * as pack from './packages/[id]/route';
import * as packages from './packages/route';
import * as salesSettings from './sales-settings/route';

type Route = (
  request: Request,
  context: { params: Promise<{ id: string; number: string }> }
) => Promise<Response>;

const ROUTES: [name: string, route: Route, role: string][] = [
  ['POST packages', packages.POST, 'admin'],
  ['PUT packages/:id', pack.PUT, 'admin'],
  ['DELETE packages/:id', pack.DELETE, 'admin'],
  ['PUT sales-settings', salesSettings.PUT, 'admin'],
  ['POST offers', offers.POST, 'agent'],
  ['PATCH offers/:id', offer.PATCH, 'agent'],
  ['DELETE offers/:id', offer.DELETE, 'agent'],
  ['POST offers/:id/paid', paid.POST, 'agent'],
  ['PATCH clients/:id', client.PATCH, 'agent'],
  ['DELETE clients/:id', client.DELETE, 'admin'],
  ['PATCH clients/:id/calls/:number', calls.PATCH, 'agent'],
  ['PATCH clients/:id/payments/:number', payments.PATCH, 'agent'],
];

let db: FakeLeadDb;

async function send(
  route: Route,
  body?: unknown,
  { id = NOBODY, number = '1' } = {}
) {
  const response = await route(
    new Request('http://localhost', {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id, number }) }
  );
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  h.db = db;
  h.requireRole
    .mockReset()
    .mockResolvedValue({ accountId: 'acc', userId: 'user' });
  db.rawInsert('packages', { id: PACKAGE, account_id: 'acc', position: 4 });
  db.rawInsert('offers', { ...anOffer({ sent_at: null }) });
  db.rawInsert('clients', { ...aClient({ offer_id: 'another' }) });
});

describe('every route', () => {
  it.each(ROUTES)('%s is only for who may', async (_name, route, role) => {
    h.requireRole.mockRejectedValue(new ForbiddenError('not you'));
    const before = structuredClone(db.tables);
    const ids = [PACKAGE, OFFER, CLIENT];
    for (const id of ids) {
      expect((await send(route, {}, { id })).status).toBe(403);
    }
    expect(h.requireRole).toHaveBeenLastCalledWith(role);
    expect(db.tables).toEqual(before);
  });

  it.each(ROUTES.filter(([name]) => name.includes(':id')))(
    '%s finds nothing at a made-up address',
    async (_name, route) => {
      const { status, body } = await send(route, {}, { id: 'x' });
      expect(status).toBe(404);
      expect(body.code).toBe('notFound');
    }
  );

  it.each([
    ['calls', calls.PATCH],
    ['payments', payments.PATCH],
  ])('counts %s from 1', async (_name, route) => {
    for (const number of ['0', '-1', '1.5', 'one', '99999']) {
      const { status } = await send(route, {}, { id: CLIENT, number });
      expect(status).toBe(404);
    }
  });
});

describe('packages', () => {
  const VALUES = { content: aPackage(), price_cents: 150_000 };

  it('go to the end of the list', async () => {
    expect(await send(packages.POST, VALUES)).toMatchObject({ status: 200 });
    expect(db.tables.packages.at(-1)).toMatchObject({
      account_id: 'acc',
      position: 5,
      ...VALUES,
    });
  });

  it('say in words what is wrong', async () => {
    const reply = await send(packages.POST, { ...VALUES, price_cents: -1 });
    expect(reply).toEqual({
      status: 400,
      body: { code: 'price', error: 'Type in a price.' },
    });
    // Nothing that can be read.
    expect((await send(packages.POST)).body.code).toBe('packageName');
  });

  it('change and go, for the account they belong to', async () => {
    const other = { ...VALUES, id: NOBODY, account_id: 'other' };
    db.rawInsert('packages', other);
    expect((await send(pack.PUT, VALUES)).status).toBe(404);
    await send(pack.DELETE);
    expect(db.tables.packages).toHaveLength(2);

    const mine = { id: PACKAGE };
    expect((await send(pack.PUT, VALUES, mine)).status).toBe(200);
    expect(db.tables.packages[0]).toMatchObject(VALUES);
    await send(pack.DELETE, undefined, mine);
    expect(db.tables.packages.map(({ id }) => id)).toEqual([NOBODY]);
  });
});

it('answers with the settings as they are kept, one row an account', async () => {
  await send(salesSettings.PUT, SETTINGS);
  const { body } = await send(salesSettings.PUT, {
    ...SETTINGS,
    contract: '  ',
    offer_days: 14,
  });
  expect(body).toMatchObject({ contract: null, clauses: null, offer_days: 14 });
  expect(db.tables.sales_settings).toHaveLength(1);
  expect(db.tables.sales_settings[0]).toMatchObject(body);
});

it('sends, withdraws or changes an offer, as asked', async () => {
  Object.assign(db.tables.accounts[0], { default_currency: 'EUR' });
  const id = OFFER;
  Object.assign(db.tables.offers[0], { valid_until: '2099-01-01' });
  const change = { price_cents: 1, installments: 1, valid_until: '2099-01-02' };
  expect((await send(offer.PATCH, change, { id })).status).toBe(200);
  expect(db.tables.offers[0]).toMatchObject({ price_cents: 1, sent_at: null });
  // Without a contract too, it has to say who sells.
  expect(await send(offer.PATCH, { action: 'sent' }, { id })).toMatchObject({
    status: 400,
    body: { code: 'contractIncomplete' },
  });
  db.rawInsert('sales_settings', {
    ...SETTINGS,
    account_id: 'acc',
    contract: null,
    clauses: null,
  });
  await send(offer.PATCH, { action: 'sent' }, { id });
  expect(db.tables.offers[0].sent_at).toEqual(expect.any(String));
  expect(await send(offer.DELETE, undefined, { id })).toMatchObject({
    status: 409,
    body: { code: 'notDraft' },
  });
  await send(offer.PATCH, { action: 'withdraw' }, { id });
  expect(db.tables.offers[0].withdrawn_at).toEqual(expect.any(String));
});

it('takes note that whoever withdrew has their receipt', async () => {
  const receipt = () => send(offer.PATCH, { action: 'receipt' }, { id: OFFER });
  expect((await receipt()).body.code).toBe('offerClosed');
  const at = '2026-12-29T09:00:00.000Z';
  Object.assign(db.tables.offers[0], { signed_at: at, cancelled_at: at });
  expect((await receipt()).status).toBe(200);
  expect(db.tables.offers[0].receipt_sent_at).toEqual(expect.any(String));
});
