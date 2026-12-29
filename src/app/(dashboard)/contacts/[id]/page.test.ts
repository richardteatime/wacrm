import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import messages from '@app-messages';

const nav = vi.hoisted(() => ({
  search: new URLSearchParams(),
  replace: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock('next/navigation', () => ({
  redirect: nav.redirect,
  useSearchParams: () => nav.search,
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  usePathname: () => '/contacts',
}));

vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }));
vi.mock('@/hooks/use-can', () => ({ useCan: () => true }));
vi.mock('@/components/contacts/contact-form', () => ({ ContactForm: () => null }));
vi.mock('@/components/contacts/import-modal', () => ({ ImportModal: () => null }));
vi.mock('@/components/contacts/custom-fields-manager', () => ({ CustomFieldsManager: () => null }));
vi.mock('@/components/contacts/phone-country-select', () => ({ PhoneCountrySelect: () => null }));
vi.mock('@/components/contacts/contact-detail-view', () => ({
  ContactDetailView: (props: {
    open: boolean;
    contactId: string | null;
    initialTab?: string;
  }) =>
    createElement('div', {
      'data-testid': 'contact-detail',
      'data-open': String(props.open),
      'data-contact': props.contactId ?? '',
      'data-tab': props.initialTab ?? '',
    }),
}));

import ContactRedirectPage from './page';
import ContactsPage from '../page';

const CONTACT_ID = '3f0c2a7e-1b2d-4c5e-8f9a-0b1c2d3e4f5a';

async function redirectTarget(id: string, tab?: string | string[]): Promise<string> {
  try {
    await ContactRedirectPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({ tab }),
    });
  } catch (err) {
    const message = (err as Error).message;
    if (message.startsWith('NEXT_REDIRECT:')) return message.slice('NEXT_REDIRECT:'.length);
    throw err;
  }
  throw new Error('page did not redirect');
}

type IntlProps = ComponentProps<typeof NextIntlClientProvider>;
const intlProps: Omit<IntlProps, 'children'> = { locale: 'en', messages, timeZone: 'UTC' };

function renderContactsPage(): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, intlProps as IntlProps, createElement(ContactsPage)),
  );
}

beforeEach(() => {
  nav.search = new URLSearchParams();
});

describe('/contacts/[id]', () => {
  it('redirects a contact id to the contacts page with the detail deep link', async () => {
    expect(await redirectTarget(CONTACT_ID)).toBe(`/contacts?contact=${CONTACT_ID}`);
  });

  it('keeps the tab to open', async () => {
    expect(await redirectTarget(CONTACT_ID, 'offers')).toBe(
      `/contacts?contact=${CONTACT_ID}&tab=offers`
    );
    expect(await redirectTarget(CONTACT_ID, ['a', 'b'])).toBe(
      `/contacts?contact=${CONTACT_ID}`
    );
  });

  it('redirects a malformed id to the plain contacts list', async () => {
    expect(await redirectTarget('not-a-uuid?x=1')).toBe('/contacts');
  });
});

describe('/contacts?contact=<id>', () => {
  it('opens the contact detail for the deep-linked contact', () => {
    nav.search = new URLSearchParams({ contact: CONTACT_ID });
    const html = renderContactsPage();
    expect(html).toContain('data-open="true"');
    expect(html).toContain(`data-contact="${CONTACT_ID}"`);
  });

  it('opens it on the tab of the deep link', () => {
    nav.search = new URLSearchParams({ contact: CONTACT_ID, tab: 'offers' });
    expect(renderContactsPage()).toContain('data-tab="offers"');
  });

  it('keeps the detail closed without a deep link or with a malformed id', () => {
    expect(renderContactsPage()).toContain('data-open="false"');
    nav.search = new URLSearchParams({ contact: 'nope' });
    const html = renderContactsPage();
    expect(html).toContain('data-open="false"');
    expect(html).toContain('data-contact=""');
  });
});
