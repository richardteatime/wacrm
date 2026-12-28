import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '@app-messages';

const can = vi.hoisted(() => ({ send: true }));
vi.mock('@/hooks/use-can', () => ({ useCan: () => can.send }));

import { OptOutBanner, OptOutStatus } from './opt-out';
import type { OptOut } from '@/lib/whatsapp/opt-out';

const copy = messages.OptOut;
const AT = '2026-12-28T10:00:00.000Z';
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
const banner = (mark: OptOut, lastInboundAt: string | null = AT) =>
  render(
    <OptOutBanner
      contact={{ id: 'ct', ...mark }}
      lastInboundAt={lastInboundAt}
      onChange={() => {}}
    />
  );
const status = (mark: OptOut) =>
  render(<OptOutStatus contact={{ id: 'ct', ...mark }} onChange={() => {}} />);

beforeEach(() => {
  can.send = true;
});

describe('OptOutBanner', () => {
  it('says that nothing leaves any more, and how to allow it again', () => {
    const html = banner({ opted_out_at: AT, opted_out_via: 'message' });
    expect(html).toContain(copy.nothingLeaves);
    expect(html).toContain(copy.allow.button);
  });

  it('says that they may be answered once they have written again', () => {
    const mark: OptOut = { opted_out_at: AT, opted_out_via: 'team' };
    const html = banner(mark, '2026-12-28T10:05:00.000Z');
    expect(html).toContain(copy.wroteAgain);
    expect(html).not.toContain(copy.nothingLeaves);
  });

  it.each<OptOut>([
    { opted_out_at: null, opted_out_via: null },
    // Only promotions stop, and answers are not promotions.
    { opted_out_at: AT, opted_out_via: 'whatsapp' },
  ])('stays away from %o', (mark) => {
    expect(banner(mark)).toBe('');
  });
});

describe('OptOutStatus', () => {
  it.each([
    ['message', copy.silenced, 'They wrote it on Dec 28, 2026'],
    ['ai', copy.silenced, 'understood it from the chat, Dec 28, 2026'],
    ['team', copy.silenced, 'Marked by hand, Dec 28, 2026'],
    ['whatsapp', copy.noMarketing, 'Chosen in WhatsApp, Dec 28, 2026'],
  ] as const)('tells how we know: %s', (via, title, how) => {
    const html = status({ opted_out_at: AT, opted_out_via: via });
    expect(html).toContain(title);
    expect(html).toContain(how);
  });

  it('offers to stop everything, also to who only refused promotions', () => {
    expect(status({})).toContain(copy.stop.button);
    expect(status({ opted_out_at: AT, opted_out_via: 'whatsapp' })).toContain(
      copy.stop.button
    );
  });

  it('changes nothing for who can only look', () => {
    can.send = false;
    expect(status({})).not.toContain('<button');
    expect(status({ opted_out_at: AT, opted_out_via: 'team' })).not.toContain(
      '<button'
    );
  });
});
