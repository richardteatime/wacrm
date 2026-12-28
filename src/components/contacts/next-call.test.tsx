import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import messages from '@app-messages';

import { CallLine } from './next-call';

const line = (status: 'booked' | 'requested') =>
  renderToStaticMarkup(
    <NextIntlClientProvider
      locale="en"
      messages={messages}
      timeZone="Europe/Rome"
    >
      <CallLine
        call={{ id: 'a1', starts_at: '2027-01-12T09:00:00Z', status }}
      />
    </NextIntlClientProvider>
  );

describe('CallLine', () => {
  it('says when the call is', () => {
    const html = line('booked');
    expect(html).toContain('Call: Tue, Jan 12, 10:00 AM');
    expect(html).not.toContain('Cal.com');
  });

  it('warns when nobody knows whether Cal.com took it', () => {
    expect(line('requested')).toContain(messages.Contacts.nextCall.unconfirmed);
  });
});
