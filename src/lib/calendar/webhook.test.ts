import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

vi.mock('@/lib/push/send', () => ({ sendPushToUsers: vi.fn() }));
const runAutomationsForTrigger = vi.hoisted(() => vi.fn());
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger }));

import { MISSED_TAG, setCallTag } from './appointments';
import type { CalendarEvent } from './calcom';
import { applyCalendarEvent } from './webhook';

const ACC = '11111111-1111-4111-8111-111111111111';
const MARCO = '22222222-2222-4222-8222-222222222222';
const ROW = '33333333-3333-4333-8333-333333333333';
const START = '2026-12-29T11:30:00.000Z';
const LATER = '2026-12-29T17:00:00.000Z';

let db: FakeLeadDb;
const calls = () => db.tables.appointments;
const alerts = () => db.tables.notifications.map((n) => n.type);
const tags = () =>
  db.tables.contact_tags.map(
    (link) => db.tables.tags.find((tag) => tag.id === link.tag_id)?.name
  );
const receive = (event: Partial<CalendarEvent> = {}) =>
  applyCalendarEvent(db as unknown as SupabaseClient, ACC, {
    status: 'booked',
    uid: 'u1',
    previousUid: null,
    start: START,
    reference: null,
    emails: ['marco@acme.it'],
    phones: ['+39 333 1234567'],
    ...event,
  });
/** What `bookCall` leaves while it waits for Cal.com. */
const askedByAgent = (over: Record<string, unknown> = {}) =>
  db.rawInsert('appointments', {
    id: ROW,
    account_id: ACC,
    contact_id: MARCO,
    external_id: null,
    starts_at: START,
    status: 'requested',
    booked_by: 'agent',
    ...over,
  });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z') });
  runAutomationsForTrigger.mockReset();
  db = new FakeLeadDb({ accountId: ACC, ownerId: 'owner' });
  db.rawInsert('contacts', {
    id: MARCO,
    account_id: ACC,
    phone: '393331234567',
    email: 'Marco@Acme.it',
    name: 'Marco',
  });
  db.rawInsert('profiles', {
    account_id: ACC,
    user_id: 'owner',
    account_role: 'owner',
  });
});
afterEach(() => vi.useRealTimers());

describe('a call booked from the link', () => {
  it('is recorded, tagged and announced once', async () => {
    await receive();
    await receive();
    expect(calls()).toMatchObject([
      {
        contact_id: MARCO,
        external_id: 'u1',
        starts_at: START,
        status: 'booked',
        booked_by: 'contact',
      },
    ]);
    expect(tags()).toEqual(['lead:booked']);
    expect(alerts()).toEqual(['appointment_booked']);
    // Automations may start from the tag.
    expect(runAutomationsForTrigger).toHaveBeenCalledTimes(1);
    expect(runAutomationsForTrigger.mock.calls[0][0]).toMatchObject({
      triggerType: 'tag_added',
      contactId: MARCO,
    });
  });

  it('finds the contact by phone, or else by email', async () => {
    await receive({ emails: ['other@acme.it'] });
    await receive({ uid: 'u2', start: LATER, phones: ['+44 20 7946 0000'] });
    expect(calls().map((call) => call.contact_id)).toEqual([MARCO, MARCO]);
  });

  it('is ignored when it is with nobody we know', async () => {
    await receive({ phones: ['+44 20 7946 0000'], emails: ['x_y@acme.it'] });
    await receive({ phones: [], emails: [] });
    expect(calls()).toEqual([]);
    expect(alerts()).toEqual([]);
  });

  it('counts once the owner has approved it', async () => {
    await receive({ status: 'requested' });
    expect(calls()).toMatchObject([{ status: 'requested' }]);
    expect(tags()).toEqual([]);
    expect(alerts()).toEqual([]);
    await receive();
    await receive({ status: 'requested' }); // late
    expect(calls()).toMatchObject([{ status: 'booked' }]);
    expect(tags()).toEqual(['lead:booked']);
    expect(alerts()).toEqual(['appointment_booked']);
  });
});

describe('a call booked by the agent', () => {
  it('is confirmed before the answer to our own request', async () => {
    askedByAgent();
    await receive({ reference: ROW, phones: [], emails: [] });
    expect(calls()).toMatchObject([
      { id: ROW, external_id: 'u1', status: 'booked', booked_by: 'agent' },
    ]);
    // The agent announces it itself, when the conversation is over.
    expect(alerts()).toEqual([]);
    expect(tags()).toEqual(['lead:booked']);
  });

  it('is the same one when the contact books that time by hand', async () => {
    askedByAgent();
    await receive();
    expect(calls()).toMatchObject([
      { id: ROW, external_id: 'u1', status: 'booked' },
    ]);
  });

  it('does not trust a reference that is not ours', async () => {
    askedByAgent({ account_id: 'other' });
    await receive({ reference: ROW, phones: [], emails: [] });
    await receive({ reference: "x' or 1", phones: [], emails: [] });
    expect(calls()).toMatchObject([{ external_id: null }]);
  });
});

describe('a call that was moved', () => {
  it('keeps its row, and people hear about the new time', async () => {
    askedByAgent({ external_id: 'u1', status: 'booked' });
    await receive({ uid: 'u2', previousUid: 'u1', start: LATER });
    expect(calls()).toMatchObject([
      { id: ROW, external_id: 'u2', starts_at: LATER, status: 'booked' },
    ]);
    expect(db.tables.notifications).toMatchObject([
      { type: 'appointment_booked', body: 'Marco · Tue, Dec 29, 06:00 PM' },
    ]);
    // Cal.com cancels the old one, which is no longer this call.
    await receive({ uid: 'u1', status: 'cancelled' });
    expect(calls()).toMatchObject([{ status: 'booked' }]);
  });

  it('waits for approval again if the page asks for it', async () => {
    await receive();
    await receive({
      uid: 'u2',
      previousUid: 'u1',
      start: LATER,
      status: 'requested',
    });
    expect(calls()).toMatchObject([
      { external_id: 'u2', starts_at: LATER, status: 'requested' },
    ]);
  });
});

describe('a call that was cancelled', () => {
  it('loses its tag, and people hear about it once', async () => {
    await receive();
    await receive({ status: 'cancelled' });
    await receive({ status: 'cancelled' });
    expect(calls()).toMatchObject([{ status: 'cancelled' }]);
    expect(tags()).toEqual([]);
    expect(alerts()).toEqual(['appointment_booked', 'appointment_cancelled']);
  });

  it('does not come back with a late event, only with a new booking', async () => {
    await receive();
    await receive({ status: 'cancelled' });
    await receive();
    expect(calls()).toMatchObject([{ status: 'cancelled' }]);
    await receive({ uid: 'u2' });
    expect(calls()).toMatchObject([
      { external_id: 'u1', status: 'cancelled' },
      { external_id: 'u2', status: 'booked' },
    ]);
    expect(tags()).toEqual(['lead:booked']);
  });

  it('leaves the tag to who has another one', async () => {
    await receive();
    await receive({ uid: 'u2', start: LATER });
    await receive({ status: 'cancelled' });
    expect(tags()).toEqual(['lead:booked']);
  });

  it('means nothing when it was never ours', async () => {
    await receive({ status: 'cancelled' });
    expect(calls()).toEqual([]);
    expect(alerts()).toEqual([]);
  });
});

describe('a call they did not show up for', () => {
  const YESTERDAY = '2026-12-27T11:30:00.000Z';
  beforeEach(async () => {
    askedByAgent({
      external_id: 'u1',
      starts_at: YESTERDAY,
      status: 'no_show',
    });
    const contact = { accountId: ACC, contactId: MARCO };
    await setCallTag(db as unknown as SupabaseClient, contact, MISSED_TAG);
  });

  it('stays missed, whatever comes in late about it', async () => {
    await receive({ start: YESTERDAY });
    await receive({ start: YESTERDAY, status: 'cancelled' });
    expect(calls()).toMatchObject([{ status: 'no_show' }]);
    expect(tags()).toEqual(['lead:missed-call']);
    expect(alerts()).toEqual([]);
  });

  it('is on again once they pick another time for it', async () => {
    await receive({ uid: 'u2', previousUid: 'u1' });
    expect(calls()).toMatchObject([
      { id: ROW, external_id: 'u2', starts_at: START, status: 'booked' },
    ]);
    expect(tags()).toEqual(['lead:booked']);
    expect(alerts()).toEqual(['appointment_booked']);
  });
});
