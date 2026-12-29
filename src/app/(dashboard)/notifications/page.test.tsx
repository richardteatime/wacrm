import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';

import messages from '@app-messages';
import type { Translate } from '@/lib/i18n/translate';
import { notificationHref, notificationText } from '@/lib/notifications/notification-text';
import type { Notification } from '@/types';

// T5F1 (S20): click target and copy for the notifications page. The page
// routes every click through `notificationHref`; this pins that wiring and
// the per-type targets.

const CONTACT_ID = '3f0c2a7e-1b2d-4c5e-8f9a-0b1c2d3e4f5a';
const CONVERSATION_ID = '4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const INTAKE_ID = '5b2c3d4e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';

const t = createTranslator({
  locale: 'en',
  messages,
  namespace: 'Notifications',
  onError: (error) => {
    throw error;
  },
}) as unknown as Translate;

function note(overrides: Partial<Notification>): Notification {
  return {
    id: 'n1',
    account_id: 'acc',
    user_id: 'user',
    type: 'conversation_assigned',
    title: 'stored title',
    created_at: '2026-07-10T08:15:42Z',
    ...overrides,
  };
}

describe('notificationHref', () => {
  it('opens the related contact for a lead_received notification', () => {
    expect(
      notificationHref(note({ type: 'lead_received', contact_id: CONTACT_ID, lead_intake_id: INTAKE_ID }))
    ).toBe(`/contacts/${CONTACT_ID}`);
  });

  it('falls back to /lead-ads for a lead_received notification without a contact', () => {
    expect(notificationHref(note({ type: 'lead_received', lead_intake_id: INTAKE_ID }))).toBe(
      '/lead-ads'
    );
  });

  it('keeps conversation_assigned opening the inbox conversation', () => {
    expect(
      notificationHref(
        note({ type: 'conversation_assigned', conversation_id: CONVERSATION_ID, contact_id: CONTACT_ID })
      )
    ).toBe(`/inbox?c=${CONVERSATION_ID}`);
  });

  it('keeps conversation_assigned without a conversation as no navigation', () => {
    expect(notificationHref(note({ type: 'conversation_assigned' }))).toBeNull();
  });
});

describe('notificationText for lead_received', () => {
  it('localizes the title and keeps the stored name · segment body', () => {
    expect(
      notificationText(
        note({ type: 'lead_received', title: 'New lead received', body: 'Giulia Bianchi · ecommerce' }),
        { contact: 'Giulia Bianchi' },
        t
      )
    ).toEqual({ title: 'New lead received', body: 'Giulia Bianchi · ecommerce' });
  });

  it.each([
    ['lead_qualified', 'Qualified lead: over to you'],
    ['lead_needs_human', 'A lead needs a person'],
  ] as const)('names the lead for %s and opens the chat', (type, title) => {
    const lead = note({ type, title: 'stored', body: 'Giulia Bianchi', conversation_id: CONVERSATION_ID });
    expect(notificationText(lead, {}, t)).toEqual({ title, body: 'Giulia Bianchi' });
    expect(notificationHref(lead)).toBe(`/inbox?c=${CONVERSATION_ID}`);
  });

  it.each([
    ['appointment_booked', 'Call booked'],
    ['appointment_cancelled', 'Call cancelled'],
  ] as const)('says who and when for %s', (type, title) => {
    const call = note({ type, title: 'stored', body: 'Giulia Bianchi · Tue, Dec 29, 12:30 PM' });
    expect(notificationText(call, {}, t)).toEqual({ title, body: call.body });
  });

  it('opens the contact when somebody books a call without ever writing', () => {
    const call = note({ type: 'appointment_booked', contact_id: CONTACT_ID });
    expect(notificationHref(call)).toBe(`/contacts/${CONTACT_ID}`);
    expect(notificationHref({ ...call, conversation_id: CONVERSATION_ID })).toBe(
      `/inbox?c=${CONVERSATION_ID}`
    );
  });

  it.each([
    ['offer_viewed', 'Offer opened'],
    ['offer_signed', 'Offer signed'],
    ['offer_declined', 'Offer declined'],
  ] as const)('opens the offers of the contact for %s', (type, title) => {
    const offer = note({
      type,
      title: 'stored',
      body: 'Giulia Bianchi · Shop',
      contact_id: CONTACT_ID,
      conversation_id: CONVERSATION_ID,
    });
    expect(notificationText(offer, {}, t)).toEqual({ title, body: offer.body });
    expect(notificationHref(offer)).toBe(`/contacts/${CONTACT_ID}?tab=offers`);
  });

  it.each([
    ['delivery_due', 'Delivery due soon'],
    ['delivery_late', 'Delivery late'],
    ['payment_late', 'Instalment not paid'],
  ] as const)('opens the client for %s', (type, title) => {
    const client = note({
      type,
      title: 'stored',
      body: 'Giulia Bianchi · Shop online · December 29, 2026',
      client_id: INTAKE_ID,
      contact_id: CONTACT_ID,
    });
    expect(notificationText(client, {}, t)).toEqual({ title, body: client.body });
    expect(notificationHref(client)).toBe(`/clients/${INTAKE_ID}`);
  });

  it('opens the limit when it is reached', () => {
    const limit = note({ type: 'daily_limit_reached', title: 'stored', body: 'stored' });
    expect(notificationHref(limit)).toBe('/settings?tab=sending');
    expect(notificationText(limit, {}, t).body).toBe(
      'The remaining ones go out tomorrow. You can change the limit in Settings.'
    );
  });

  it('leaves conversation_assigned copy unchanged', () => {
    expect(
      notificationText(note({ type: 'conversation_assigned' }), { actor: 'Ana', contact: 'Acme' }, t)
    ).toEqual({
      title: 'New conversation assigned',
      body: 'Ana assigned you a conversation with Acme',
    });
  });
});

describe('notifications page wiring', () => {
  const source = readFileSync(
    join(process.cwd(), 'src/app/(dashboard)/notifications/page.tsx'),
    'utf8'
  );

  it('routes clicks through notificationHref and has a lead_received icon', () => {
    expect(source).toMatch(/notificationHref\(n\)/);
    expect(source).toMatch(/lead_received:\s*\w+/);
  });
});
