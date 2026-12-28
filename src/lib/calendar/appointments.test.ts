import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const sendPushToUsers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/push/send', () => ({ sendPushToUsers }));

import {
  announceCall,
  bookCall,
  loadCalendar,
  type AccountCalendar,
} from './appointments';
import {
  currentAppointment,
  missedCall,
  nextAppointment,
} from './next-appointment';

const START = '2026-12-29T11:30:00.000Z';
const LATER = '2026-12-29T17:00:00.000Z';
const fetchMock = vi.fn();
let db: FakeLeadDb;
let calendar: AccountCalendar;
const client = () => db as unknown as SupabaseClient;
const calls = () => db.tables.appointments;
const book = () =>
  bookCall(client(), calendar, {
    accountId: 'acc',
    contactId: 'ct',
    start: START,
    name: 'Marco',
    email: 'marco@acme.it',
  });

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status })
  );
}
const freeTimes = (...starts: string[]) => ({
  data: { day: starts.map((start) => ({ start })) },
});

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  Object.assign(db.tables.accounts[0], {
    booking_url: 'https://cal.com/ada/intro',
    time_zone: 'Europe/Rome',
  });
  db.rawInsert('contacts', {
    id: 'ct',
    account_id: 'acc',
    phone: '393331234567',
  });
  calendar = (await loadCalendar(client(), 'acc'))!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadCalendar', () => {
  it('needs a booking page', async () => {
    expect(calendar).toMatchObject({
      page: { url: 'https://cal.com/ada/intro' },
      timeZone: 'Europe/Rome',
    });
    db.tables.accounts[0].booking_url = null;
    await expect(loadCalendar(client(), 'acc')).resolves.toBeNull();
  });
});

const add = (starts_at: string, status: string) =>
  db.rawInsert('appointments', { contact_id: 'ct', starts_at, status });

describe('nextAppointment', () => {
  it('is the first one ahead that was not cancelled', async () => {
    await expect(nextAppointment(client(), 'ct')).resolves.toBeNull();
    add('2026-12-27T11:30:00.000Z', 'booked');
    add('2026-12-28T11:30:00.000Z', 'cancelled');
    await expect(nextAppointment(client(), 'ct')).resolves.toBeNull();
    add(LATER, 'booked');
    add(START, 'requested');
    await expect(nextAppointment(client(), 'ct')).resolves.toMatchObject({
      starts_at: START,
    });
  });
});

describe('currentAppointment', () => {
  const current = () => currentAppointment(client(), 'ct');

  it('is the last one of these days, until there is one ahead', async () => {
    add('2026-12-24T11:30:00.000Z', 'booked');
    await expect(current()).resolves.toBeNull();
    add('2026-12-27T11:30:00.000Z', 'no_show');
    // Never confirmed, or called off: neither took place.
    add('2026-12-27T15:00:00.000Z', 'requested');
    add('2026-12-27T16:00:00.000Z', 'cancelled');
    await expect(current()).resolves.toMatchObject({ status: 'no_show' });
    add('2026-12-28T08:30:00.000Z', 'booked');
    await expect(current()).resolves.toMatchObject({
      starts_at: '2026-12-28T08:30:00.000Z',
    });
    add(LATER, 'booked');
    add(START, 'requested');
    await expect(current()).resolves.toMatchObject({ starts_at: START });
  });
});

describe('missedCall', () => {
  const missed = () => missedCall(client(), 'ct');

  it('is when it was, unless they have another one since', async () => {
    await expect(missed()).resolves.toBeNull();
    add('2026-12-20T11:30:00.000Z', 'booked');
    await expect(missed()).resolves.toBeNull();
    const yesterday = '2026-12-27T11:30:00.000Z';
    add(yesterday, 'no_show');
    add(LATER, 'cancelled');
    await expect(missed()).resolves.toBe(yesterday);
    add(START, 'requested');
    await expect(missed()).resolves.toBeNull();
  });
});

describe('bookCall', () => {
  it('records the call before and after asking for it', async () => {
    fetchMock.mockImplementationOnce(async () => {
      expect(calls()).toMatchObject([
        { contact_id: 'ct', starts_at: START, status: 'requested' },
      ]);
      return Response.json({ data: { uid: 'u1', status: 'accepted' } });
    });
    await expect(book()).resolves.toEqual({ status: 'booked' });
    expect(calls()).toMatchObject([
      { external_id: 'u1', status: 'booked', booked_by: 'agent' },
    ]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.attendee.phoneNumber).toBe('+393331234567');
    expect(body.metadata.wacrm_appointment).toBe(calls()[0].id);
  });

  it('leaves a call the owner must approve to a person', async () => {
    answer({ data: { uid: 'u1', status: 'pending' } });
    await expect(book()).resolves.toEqual({ status: 'unconfirmed' });
    expect(calls()).toMatchObject([{ external_id: 'u1', status: 'requested' }]);
  });

  it('forgets a time that somebody else took', async () => {
    answer({}, 400);
    answer(freeTimes(LATER));
    await expect(book()).resolves.toEqual({
      status: 'taken',
      openings: [LATER],
    });
    expect(calls()).toEqual([]);
  });

  it.each([
    [
      'is refused while the time is free',
      () => {
        answer({}, 400);
        answer(freeTimes(START, LATER));
      },
    ],
    [
      'is refused and the free times are unknown',
      () => {
        answer({}, 400);
        answer({}, 500);
      },
    ],
    [
      'gets no answer',
      () => {
        fetchMock.mockRejectedValueOnce(new Error('timeout'));
      },
    ],
    ['breaks Cal.com', () => answer({}, 502)],
  ])('never books again a call that %s', async (_name, happens) => {
    happens();
    await expect(book()).resolves.toEqual({ status: 'unconfirmed' });
    expect(calls()).toMatchObject([{ status: 'requested' }]);
    const asked = fetchMock.mock.calls.length;
    await expect(book()).resolves.toEqual({ status: 'unconfirmed' });
    expect(fetchMock).toHaveBeenCalledTimes(asked);
    expect(calls()).toHaveLength(1);
  });

  it('asks nothing when it cannot write it down', async () => {
    db.failInserts.appointments = 1;
    await expect(book()).rejects.toMatchObject({ code: '08006' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('announceCall', () => {
  it('says who and when, in the time of the account', async () => {
    Object.assign(db.tables.contacts[0], { name: 'Marco' });
    db.rawInsert('profiles', {
      account_id: 'acc',
      user_id: 'owner',
      account_role: 'owner',
    });
    await announceCall(client(), 'appointment_booked', {
      accountId: 'acc',
      contactId: 'ct',
      start: START,
    });
    expect(db.tables.notifications).toMatchObject([
      {
        user_id: 'owner',
        type: 'appointment_booked',
        contact_id: 'ct',
        conversation_id: null,
        body: 'Marco · Tue, Dec 29, 12:30 PM',
      },
    ]);
    expect(sendPushToUsers).toHaveBeenCalledWith({
      accountId: 'acc',
      userIds: ['owner'],
      kind: 'appointment_booked',
    });
  });
});
