import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createBooking,
  fetchFreeTimes,
  isSignedByCalendar,
  parseBookingUrl,
  parseCalendarEvent,
  parseNoShow,
} from './calcom';

const fetchMock = vi.fn();
const NOW = new Date('2026-12-28T09:10:00.000Z');
const page = parseBookingUrl('https://cal.com/ada/intro')!;

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status })
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('parseBookingUrl', () => {
  it.each([
    ['https://cal.com/ada/intro', { username: 'ada' }],
    [' cal.com/ada/intro/ ', { username: 'ada' }],
    ['http://www.cal.com/ada/intro?date=2026-12-29#x', { username: 'ada' }],
    ['https://cal.com/team/acme/intro', { teamSlug: 'acme' }],
    [
      'https://acme.cal.com/ada/intro',
      { username: 'ada', organizationSlug: 'acme' },
    ],
  ])('reads %s', (url, event) => {
    expect(parseBookingUrl(url)).toMatchObject({
      api: 'https://api.cal.com/v2',
      event: { eventTypeSlug: 'intro', ...event },
    });
  });

  it('keeps the link without the day that was open', () => {
    expect(parseBookingUrl('cal.com/ada/intro/?month=2026-12')?.url).toBe(
      'https://cal.com/ada/intro'
    );
  });

  it('asks the European service about European accounts', () => {
    expect(parseBookingUrl('https://cal.eu/ada/intro')?.api).toBe(
      'https://api.cal.eu/v2'
    );
  });

  it.each([
    '',
    'https://cal.com',
    'https://cal.com/ada',
    'https://cal.com/ada/intro/extra',
    'https://cal.com/team/acme',
    'https://cal.com/ada+bob/intro',
    'https://calendly.com/ada/intro',
    'https://cal.com.evil.it/ada/intro',
    'https://cal.com/%E0%A4%A/intro',
    'not a link',
  ])('refuses %j', (url) => {
    expect(parseBookingUrl(url)).toBeNull();
  });
});

describe('fetchFreeTimes', () => {
  it('returns the times from now on, in order', async () => {
    answer({
      status: 'success',
      data: {
        '2026-12-29': [{ start: '2026-12-29T12:30:00.000+01:00' }],
        '2026-12-28': [
          { start: '2026-12-28T10:00:00.000+01:00' },
          { start: '2026-12-28T18:00:00.000+01:00' },
        ],
      },
    });
    await expect(fetchFreeTimes(page, NOW)).resolves.toEqual([
      '2026-12-28T17:00:00.000Z',
      '2026-12-29T11:30:00.000Z',
    ]);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://api.cal.com/v2/slots');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      eventTypeSlug: 'intro',
      username: 'ada',
      start: '2026-12-28T09:10:00.000Z',
      end: '2027-01-03T09:10:00.000Z',
    });
  });

  it('has none when everything is taken', async () => {
    answer({ status: 'success', data: {} });
    await expect(fetchFreeTimes(page, NOW)).resolves.toEqual([]);
  });

  it('tells a wrong page from a service that is down', async () => {
    answer({ status: 'error' }, 404);
    await expect(fetchFreeTimes(page, NOW)).rejects.toMatchObject({
      failure: 'refused',
    });
    answer({}, 502);
    await expect(fetchFreeTimes(page, NOW)).rejects.toMatchObject({
      failure: 'uncertain',
    });
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(fetchFreeTimes(page, NOW)).rejects.toMatchObject({
      failure: 'uncertain',
    });
    fetchMock.mockResolvedValueOnce(new Response('<html>'));
    await expect(fetchFreeTimes(page, NOW)).rejects.toMatchObject({
      failure: 'uncertain',
    });
  });
});

describe('createBooking', () => {
  const booking = {
    start: '2026-12-29T11:30:00.000Z',
    name: 'Marco',
    email: 'marco@acme.it',
    phone: '+393331234567',
    timeZone: 'Europe/Rome',
    reference: 'ref-1',
  };

  it('books the time for the lead', async () => {
    answer({ status: 'success', data: { uid: 'u1', status: 'accepted' } }, 201);
    await expect(createBooking(page, booking)).resolves.toEqual({
      uid: 'u1',
      confirmed: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.cal.com/v2/bookings');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      eventTypeSlug: 'intro',
      username: 'ada',
      start: booking.start,
      attendee: {
        name: 'Marco',
        email: 'marco@acme.it',
        timeZone: 'Europe/Rome',
        phoneNumber: '+393331234567',
        language: 'it',
      },
      metadata: { wacrm_appointment: 'ref-1' },
    });
  });

  it('says when the owner still has to approve it', async () => {
    answer({ data: { uid: 'u1', status: 'pending' } }, 201);
    await expect(
      createBooking(page, { ...booking, phone: null })
    ).resolves.toEqual({ uid: 'u1', confirmed: false });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).attendee).toEqual({
      name: 'Marco',
      email: 'marco@acme.it',
      timeZone: 'Europe/Rome',
    });
  });

  it('does not take a strange answer for a booking', async () => {
    answer({ data: {} }, 201);
    await expect(createBooking(page, booking)).rejects.toMatchObject({
      failure: 'uncertain',
    });
  });

  it('keeps what Cal.com says about the person out of the error', async () => {
    answer({ error: { message: 'marco@acme.it is not valid' } }, 400);
    const error = await createBooking(page, booking).catch((err) => err);
    expect(error.failure).toBe('refused');
    expect(String(error)).not.toContain('marco');
  });
});

describe('isSignedByCalendar', () => {
  const sign = (body: string, secret: string) =>
    createHmac('sha256', secret).update(body).digest('hex');

  it('accepts only the body signed with our secret', () => {
    expect(isSignedByCalendar('{}', sign('{}', 's'), 's')).toBe(true);
    expect(isSignedByCalendar('{ }', sign('{}', 's'), 's')).toBe(false);
    expect(isSignedByCalendar('{}', sign('{}', 'other'), 's')).toBe(false);
    for (const wrong of [null, '', 'no-secret-provided', 'zz']) {
      expect(isSignedByCalendar('{}', wrong, 's')).toBe(false);
    }
  });
});

describe('parseCalendarEvent', () => {
  const payload = {
    uid: 'u1',
    startTime: '2026-12-29T11:30:00Z',
    attendees: [
      { email: 'marco@acme.it', name: 'Marco', phoneNumber: '+393331234567' },
    ],
    responses: {
      email: { label: 'email_address', value: 'marco@acme.it' },
      attendeePhoneNumber: { label: 'phone', value: '+39 333 1234567' },
    },
    userFieldsResponses: {
      goal: { label: 'What do you sell?', value: ' Coffee ' },
      notes: { label: 'Anything else?', value: '' },
      terms: { label: 'I agree', value: true },
    },
    eventTitle: 'First call',
    metadata: { wacrm_appointment: 'ref-1' },
  };

  it('reads who booked, when, and what they were asked', () => {
    expect(
      parseCalendarEvent({ triggerEvent: 'BOOKING_CREATED', payload })
    ).toEqual({
      status: 'booked',
      uid: 'u1',
      previousUid: null,
      start: '2026-12-29T11:30:00.000Z',
      reference: 'ref-1',
      title: 'First call',
      name: 'Marco',
      emails: ['marco@acme.it'],
      phones: ['+393331234567', '+39 333 1234567'],
      answers: [{ question: 'What do you sell?', answer: 'Coffee' }],
    });
  });

  it.each([
    ['BOOKING_REQUESTED', 'requested'],
    ['BOOKING_RESCHEDULED', 'booked'],
    ['BOOKING_CANCELLED', 'cancelled'],
    ['BOOKING_REJECTED', 'cancelled'],
  ])('takes %s for %s', (triggerEvent, status) => {
    expect(
      parseCalendarEvent({
        triggerEvent,
        payload: {
          uid: 'u2',
          startTime: payload.startTime,
          rescheduleUid: 'u1',
        },
      })
    ).toMatchObject({ status, uid: 'u2', previousUid: 'u1', emails: [] });
  });

  it.each([
    null,
    'x',
    [],
    {},
    { triggerEvent: 'PING', payload },
    { triggerEvent: 'MEETING_ENDED', payload },
    { triggerEvent: 'BOOKING_CREATED' },
    { triggerEvent: 'BOOKING_CREATED', payload: { uid: 'u1' } },
    {
      triggerEvent: 'BOOKING_CREATED',
      payload: { startTime: payload.startTime },
    },
  ])('has nothing to say about %j', (body) => {
    expect(parseCalendarEvent(body)).toBeNull();
  });
});

describe('parseNoShow', () => {
  const guest = (noShow: unknown) => ({ email: 'marco@acme.it', noShow });
  const marked = (
    attendees: unknown,
    triggerEvent = 'BOOKING_NO_SHOW_UPDATED'
  ) =>
    parseNoShow({
      triggerEvent,
      payload: { bookingUid: 'u1', bookingId: 7, attendees },
    });

  it('says which call nobody came to', () => {
    expect(marked([guest(true)])).toBe('u1');
  });

  it.each([
    ['the mark was taken back', marked([guest(false)])],
    ['one of them came', marked([guest(true), guest(false)])],
    ['it does not say who', marked([])],
    ['it is unreadable', marked('marco')],
    ['it is about something else', marked([guest(true)], 'BOOKING_CREATED')],
    ['there is nothing at all', parseNoShow(null)],
  ])('says nothing when %s', (_name, uid) => {
    expect(uid).toBeNull();
  });
});
