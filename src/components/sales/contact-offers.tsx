'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { FileSignature, Loader2, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useLoaded } from '@/hooks/use-loaded';
import { loadContactSales } from '@/lib/sales/queries';
import { createClient } from '@/lib/supabase/client';
import type { Contact } from '@/types';
import { OfferCard } from './offer-card';
import { OfferDialog } from './offer-dialog';

/**
 * The offers of a contact, and a new one. Next to a chat it is only there
 * for accounts that send offers.
 */
export function ContactOffers({
  contact,
  version,
  onChange,
  isAside = false,
}: {
  contact: Contact;
  /** Loads them again whenever it changes. */
  version?: string | null;
  /** They became a client: their tags and deals are not what they were. */
  onChange?: () => void;
  isAside?: boolean;
}) {
  const t = useTranslations('Sales.offers');
  const { accountId } = useAuth();
  const canSend = useCan('send-messages');
  const [isCreating, setIsCreating] = useState(false);

  const contactId = contact.id;
  const load = useCallback(
    () => loadContactSales(createClient(), accountId!, contactId),
    [accountId, contactId]
  );
  const {
    data: sales,
    hasFailed,
    reload,
  } = useLoaded(accountId ? load : null, version);

  if (!sales) {
    if (isAside) return null;
    return hasFailed ? (
      <p className="text-muted-foreground">{t('loadFailed')}</p>
    ) : (
      <Loader2 className="text-muted-foreground mx-auto my-8 size-5 animate-spin" />
    );
  }

  const { offers, packages } = sales;
  if (isAside && offers.length === 0 && packages.length === 0) return null;

  const content = (
    <div className="space-y-3">
      {offers.length > 0 ? (
        <ul className="space-y-3">
          {offers.map((offer) => (
            <OfferCard
              key={offer.id}
              offer={offer}
              contact={contact}
              sales={sales}
              onChange={async (isClient) => {
                await reload();
                if (isClient) onChange?.();
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          {packages.length > 0 ? t('none') : t('noPackages')}
        </p>
      )}
      {canSend &&
        (packages.length > 0 ? (
          <Button
            variant={offers.length > 0 ? 'outline' : 'default'}
            size={isAside ? 'sm' : 'default'}
            onClick={() => setIsCreating(true)}
          >
            <Plus className="size-4" />
            {t('new')}
          </Button>
        ) : (
          <Link
            href="/settings?tab=offers"
            className="text-primary underline-offset-4 hover:underline"
          >
            {t('toSettings')}
          </Link>
        ))}
      {isCreating && (
        <OfferDialog
          contact={contact}
          sales={sales}
          onClose={() => setIsCreating(false)}
          onSaved={reload}
        />
      )}
    </div>
  );
  if (!isAside) return content;
  return (
    <section>
      <div className="border-border my-4 border-t" />
      <h4 className="text-muted-foreground mb-2 flex items-center gap-2 px-1 text-xs font-medium tracking-wider uppercase">
        <FileSignature className="h-3 w-3" />
        {t('title')}
      </h4>
      {content}
    </section>
  );
}
