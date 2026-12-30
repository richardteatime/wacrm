import { createHmac, timingSafeEqual } from 'node:crypto';

// The three things we need from Cal.com: free times, a booking, and what
// its webhook says. Public event types ask for no key.
// https://cal.com/docs/api-reference/v2

export interface BookingPage {
  /** The link to share, without the day somebody had open when copying it. */
  url: string;
  api: string;
  /** What names the event type in every request. */
  event: Record<string, string>;
}

const PERSONAL_HOSTS = new Set(['app', 'www']);

/**
 * A booking link as people copy it: cal.com/ada/intro, cal.com/team/acme/intro,
 * acme.cal.com/ada/intro, or the same on cal.eu. Null for anything else.
 */
export function parseBookingUrl(raw: string): BookingPage | null {
  const text = raw.trim();
  let url: URL;
  let path: string[];
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    path = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const host = /^(?:([a-z0-9-]+)\.)?cal\.(com|eu)$/.exec(url.hostname);
  if (!host) return null;
  const [, organization, region] = host;
  const ofTeam = path[0] === 'team';
  const [owner, eventTypeSlug, ...rest] = ofTeam ? path.slice(1) : path;
  // "ada+bob" is a group of people, which has no event type of its own.
  if (!owner || !eventTypeSlug || rest.length > 0 || owner.includes('+')) {
    return null;
  }
  return {
    url: `https://${url.hostname}/${path.map(encodeURIComponent).join('/')}`,
    api: `https://api.cal.${region}/v2`,
    event: {
      eventTypeSlug,
      [ofTeam ? 'teamSlug' : 'username']: owner,
      ...(organization &&
        !PERSONAL_HOSTS.has(organization) && {
          organizationSlug: organization,
        }),
    },
  };
}

/**
 * `refused`: Cal.com said no, nothing was booked.
 * `uncertain`: it may have done it all the same.
 */
export class CalendarError extends Error {
  constructor(
    readonly failure: 'refused' | 'uncertain',
    message: string,
    cause?: unknown
  ) {
    super(message, { cause });
    this.name = 'CalendarError';
  }
}

async function request(
  url: string | URL,
  version: string,
  timeoutMs: number,
  init: RequestInit = {}
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'cal-api-version': version,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new CalendarError('uncertain', 'Cal.com did not answer', err);
  }
  // Its error text may repeat the attendee's data: keep it out of the logs.
  if (!res.ok) {
    throw new CalendarError(
      res.status < 500 ? 'refused' : 'uncertain',
      `Cal.com answered ${res.status}`
    );
  }
  return res.json().catch((err) => {
    throw new CalendarError('uncertain', 'Cal.com sent no JSON', err);
  });
}

/** How far ahead times are offered: "Thursday" is then never ambiguous. */
const DAYS_AHEAD = 6;

/** Start times still free from now on, ISO in UTC, earliest first. */
export async function fetchFreeTimes(
  page: BookingPage,
  now: Date,
  timeoutMs = 5_000
): Promise<string[]> {
  const url = new URL(`${page.api}/slots`);
  const end = new Date(now.getTime() + DAYS_AHEAD * 86_400_000);
  url.search = new URLSearchParams({
    ...page.event,
    start: now.toISOString(),
    end: end.toISOString(),
  }).toString();
  const body = (await request(url, '2024-09-04', timeoutMs)) as {
    data?: Record<string, { start?: unknown }[]>;
  };
  return Object.values(body.data ?? {})
    .flat()
    .map((slot) => Date.parse(String(slot?.start)))
    .filter((time) => time >= now.getTime())
    .sort((a, b) => a - b)
    .map((time) => new Date(time).toISOString());
}

export interface BookingRequest {
  start: string;
  name: string;
  email: string;
  phone: string | null;
  timeZone: string;
  /** Comes back in the webhook, to recognise a booking of ours. */
  reference: string;
}

/**
 * Book a time. `confirmed` is false when the event type wants the owner's
 * approval first.
 */
export async function createBooking(
  page: BookingPage,
  booking: BookingRequest
): Promise<{ uid: string; confirmed: boolean }> {
  const { start, name, email, phone, timeZone, reference } = booking;
  const body = (await request(`${page.api}/bookings`, '2026-02-25', 20_000, {
    method: 'POST',
    body: JSON.stringify({
      ...page.event,
      start,
      attendee: {
        name,
        email,
        timeZone,
        ...(phone && { phoneNumber: phone }),
        // Cal.com writes to them in English unless told otherwise.
        ...(phone?.startsWith('+39') && { language: 'it' }),
      },
      metadata: { [REFERENCE_KEY]: reference },
    }),
  })) as { data?: { uid?: unknown; status?: unknown } };
  const { uid, status } = body.data ?? {};
  if (typeof uid !== 'string' || !uid) {
    throw new CalendarError('uncertain', 'Cal.com sent no booking uid');
  }
  return { uid, confirmed: status === 'accepted' };
}

const REFERENCE_KEY = 'wacrm_appointment';

/** Cal.com signs the raw body with the secret typed in its settings. */
export function isSignedByCalendar(
  rawBody: string,
  signature: string | null,
  secret: string
): boolean {
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from((signature ?? '').replace(/^sha256=/, ''), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface CalendarEvent {
  status: 'requested' | 'booked' | 'cancelled';
  uid: string;
  /** The booking this one replaces, when a call was moved. */
  previousUid: string | null;
  start: string;
  /** Our `reference`, when we made the booking. */
  reference: string | null;
  /** What the call is called on the booking page. */
  title: string | null;
  name: string | null;
  emails: string[];
  phones: string[];
  /** The questions the owner added to the booking page. */
  answers: { question: string; answer: string }[];
}

const EVENT_STATUS: Record<string, CalendarEvent['status']> = {
  BOOKING_REQUESTED: 'requested',
  BOOKING_CREATED: 'booked',
  BOOKING_RESCHEDULED: 'booked',
  BOOKING_CANCELLED: 'cancelled',
  BOOKING_REJECTED: 'cancelled',
};

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {};
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** The uid of a booking nobody came to, when that is what the call says. */
export function parseNoShow(body: unknown): string | null {
  const { triggerEvent, payload: rawPayload } = object(body);
  if (triggerEvent !== 'BOOKING_NO_SHOW_UPDATED') return null;
  // Only the guests whose mark has changed, which may also be taken back.
  const { attendees, bookingUid } = object(rawPayload);
  const marked = Array.isArray(attendees) ? attendees.map(object) : [];
  const nobodyCame =
    marked.length > 0 && marked.every(({ noShow }) => noShow === true);
  return nobodyCame ? text(bookingUid) : null;
}

/** What a webhook call says about a booking, or null if nothing we follow. */
export function parseCalendarEvent(body: unknown): CalendarEvent | null {
  const { triggerEvent, payload: rawPayload } = object(body);
  const status = EVENT_STATUS[String(triggerEvent)];
  const payload = object(rawPayload);
  const uid = text(payload.uid);
  const start = Date.parse(text(payload.startTime) ?? '');
  if (!status || !uid || Number.isNaN(start)) return null;

  const attendees = Array.isArray(payload.attendees)
    ? payload.attendees.map(object)
    : [];
  // Booking questions, as { label, value } or as the plain answer.
  const answers = object(payload.responses);
  const answer = (key: string) =>
    text(object(answers[key]).value) ?? text(answers[key]);
  const added = Object.values(object(payload.userFieldsResponses)).map(object);
  const known = (values: (string | null)[]) => [
    ...new Set(values.filter((value) => value !== null)),
  ];
  return {
    status,
    uid,
    previousUid: text(payload.rescheduleUid),
    start: new Date(start).toISOString(),
    reference: text(object(payload.metadata)[REFERENCE_KEY]),
    title: text(payload.eventTitle),
    name: text(attendees[0]?.name),
    emails: known([...attendees.map((a) => text(a.email)), answer('email')]),
    phones: known([
      ...attendees.map((a) => text(a.phoneNumber)),
      answer('attendeePhoneNumber'),
      answer('phone'),
      answer('smsReminderNumber'),
    ]),
    answers: added.flatMap((field) => {
      const question = text(field.label);
      const reply = text(field.value);
      return question && reply ? [{ question, answer: reply }] : [];
    }),
  };
}
