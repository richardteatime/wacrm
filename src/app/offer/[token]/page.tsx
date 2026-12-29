import { cache } from 'react';
import type { Metadata, Viewport } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { OfferPage } from '@/components/sales/offer-page';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { isMemberOf } from '@/lib/sales/api';
import { findOffer } from '@/lib/sales/offer-page';

// Where a contact reads their offer and signs it: no login, the link is
// enough. It is read here; opening, signing and saying no go through
// /api/offer/[token].

type Props = { params: Promise<{ token: string }> };

const loadOffer = cache(async (token: string) =>
  findOffer(supabaseAdmin(), token)
);

export const viewport: Viewport = {
  themeColor: '#f9fafb',
  colorScheme: 'light',
};

/** What a chat shows of the link: who it is from, and no price. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = await getTranslations('Offer');
  const found = await loadOffer((await params).token);
  const title = found
    ? t('metaTitle', { from: found.view.from })
    : t('missingTitle');
  const description = t('metaDescription');
  return {
    title: { absolute: title },
    description,
    openGraph: { title, description, type: 'website' },
    // The address lets people in: it is not to be passed on.
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
  };
}

export default async function Page({ params }: Props) {
  const { token } = await params;
  const found = await loadOffer(token);
  if (!found) notFound();
  return (
    <OfferPage
      token={token}
      initial={found.view}
      isPreview={await isMemberOf(found.offer.account_id)}
    />
  );
}
