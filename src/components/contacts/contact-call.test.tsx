import {
  createTranslator,
  NextIntlClientProvider,
  type useTranslations,
} from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '@app-messages';
import type { MissedCallPlan } from '@/lib/ai/lead-agent/missed-call';
import type { Appointment } from '@/lib/calendar/next-appointment';

const can = vi.hoisted(() => ({ send: true }));
vi.mock('@/hooks/use-can', () => ({ useCan: () => can.send }));

import { CallLine, planText } from './contact-call';

const copy = messages.Contacts.call;
const STARTS = '2027-01-12T09:00:00Z';
const BEFORE = '2027-01-12T08:59:00Z';
const line = (status: Appointment['status'], now = STARTS) =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="Europe/Rome"
      now={new Date(now)}
    >
      <CallLine
        call={{ id: 'a1', starts_at: STARTS, status }}
        onChange={() => {}}
      />
    </NextIntlClientProvider>
  );

beforeEach(() => {
  can.send = true;
});

describe('CallLine', () => {
  it('says when the call is', () => {
    const html = line('booked', BEFORE);
    expect(html).toContain('Call: Tue, Jan 12, 10:00 AM');
    expect(html).not.toContain('Cal.com');
    expect(html).not.toContain('<button');
  });

  it('warns when nobody knows whether Cal.com took it', () => {
    const html = line('requested');
    expect(html).toContain(copy.unconfirmed);
    expect(html).not.toContain('<button');
  });

  it('can be marked as missed once it has begun, by who can write', () => {
    expect(line('booked')).toContain(copy.mark);
    can.send = false;
    expect(line('booked')).not.toContain('<button');
  });

  it('says that it was missed, and asks no more', () => {
    const html = line('no_show');
    expect(html).toContain('Missed call: Tue, Jan 12, 10:00 AM');
    expect(html).not.toContain('<button');
  });
});

describe('planText', () => {
  const t = createTranslator({
    locale: 'en',
    messages,
    namespace: 'Contacts.call',
  }) as ReturnType<typeof useTranslations<'Contacts.call'>>;
  const say = (plan: MissedCallPlan) => planText(plan, t, () => 'Wed, 8:30 AM');

  it('says who writes, and when', () => {
    expect(say({ by: 'agent', at: null })).toBe(`${copy.agent} ${copy.now}`);
    const text = say({ by: 'template', at: STARTS, template: 'missed_call' });
    expect(text).toContain('the template “missed_call” goes out');
    expect(text).toContain('The message goes out Wed, 8:30 AM');
  });

  it.each([
    ['has_offer', copy.has_offer],
    ['agent_off', copy.agent_off],
    ['opted_out', copy.opted_out],
    ['no_template', copy.no_template],
    [null, copy.other],
  ] as const)('says that nobody does, and why: %s', (why, text) => {
    expect(say({ by: null, why })).toBe(text);
  });
});
