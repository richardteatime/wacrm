import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import messages from '@app-messages';

import type { LeadAdsSubmission } from '@/lib/meta-lead-ads/types';
import { FormsList, SubmissionsTable } from './lead-ads-tables';

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
}

const submission: LeadAdsSubmission = {
  id: 'intake-1',
  submitted_at: '2026-01-15T10:00:00.000Z',
  form_id: '701',
  form_name: 'Ecommerce form',
  campaign_id: 'cmp-1',
  campaign_name: 'Synthetic Campaign',
  ad_name: 'Synthetic Ad',
  name: 'Mario Finto',
  phone: '393331234567',
  email: 'mario@example.test',
  segment: 'ecommerce',
  contact_id: 'contact-1',
  deal: { id: 'deal-1', title: 'Lead ecommerce · Mario Finto', status: 'open' },
};

describe('SubmissionsTable', () => {
  it('shows time, form and campaign, contact, segment and the linked deal', () => {
    const html = wrap(<SubmissionsTable submissions={[submission]} error={false} />);
    expect(html).toContain('Jan 15, 2026');
    expect(html).toContain('Ecommerce form');
    expect(html).toContain('Synthetic Campaign');
    expect(html).toContain('Mario Finto');
    expect(html).toContain('+393331234567');
    expect(html).toContain('mario@example.test');
    expect(html).toContain('href="/contacts/contact-1"');
    expect(html).toContain('ecommerce');
    expect(html).toContain('Lead ecommerce · Mario Finto');
    expect(html).toContain('href="/pipelines"');
  });

  it('falls back to ids and a dash when names or a deal are missing', () => {
    const html = wrap(
      <SubmissionsTable
        submissions={[
          { ...submission, form_name: null, campaign_name: null, contact_id: null, deal: null },
        ]}
        error={false}
      />
    );
    expect(html).toContain('701');
    expect(html).toContain('cmp-1');
    expect(html).toContain('No deal');
    expect(html).not.toContain('href="/contacts/');
  });

  it('renders the empty and error states', () => {
    expect(wrap(<SubmissionsTable submissions={[]} error={false} />)).toContain(
      'No leads received yet'
    );
    expect(wrap(<SubmissionsTable submissions={[]} error />)).toContain(
      'Could not load received leads'
    );
  });
});

describe('FormsList', () => {
  it('lists forms with their status', () => {
    const html = wrap(
      <FormsList forms={[{ id: '701', name: 'Ecommerce form', status: 'ACTIVE' }]} error={null} loading={false} />
    );
    expect(html).toContain('Ecommerce form');
    expect(html).toContain('ACTIVE');
    expect(html).toContain('701');
  });

  it('renders empty, loading and error states', () => {
    expect(wrap(<FormsList forms={[]} error={null} loading={false} />)).toContain(
      'No lead forms found for this Page'
    );
    expect(wrap(<FormsList forms={[]} error={null} loading />)).toContain('Loading forms');
    expect(wrap(<FormsList forms={[]} error="not_configured" loading={false} />)).toContain(
      'Save the connection first'
    );
    expect(wrap(<FormsList forms={[]} error="graph_error" loading={false} />)).toContain(
      'Meta rejected the request'
    );
  });
});
