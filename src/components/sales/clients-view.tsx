'use client';

import { useCallback } from 'react';
import { Loader2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useLoaded } from '@/hooks/use-loaded';
import { loadSalesAccount } from '@/lib/sales/account';
import { loadClients, loadOffers } from '@/lib/sales/queries';
import { createClient } from '@/lib/supabase/client';
import { ClientList } from './client-list';
import { OfferList } from './offer-list';

/** Who has bought, and every offer on its way. */
export function ClientsView() {
  const t = useTranslations('Sales.clients');
  const { accountId } = useAuth();
  const router = useRouter();
  const isOffers = useSearchParams().get('tab') === 'offers';

  const load = useCallback(async () => {
    const db = createClient();
    const [clients, offers, account] = await Promise.all([
      loadClients(db),
      loadOffers(db),
      loadSalesAccount(db, accountId!),
    ]);
    return { clients, offers, account };
  }, [accountId]);
  const { data, hasFailed } = useLoaded(accountId ? load : null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-foreground text-2xl font-bold tracking-tight">
          {t('title')}
        </h1>
        <p className="text-muted-foreground mt-1 text-sm">{t('description')}</p>
      </div>
      <Tabs
        value={isOffers ? 'offers' : 'clients'}
        onValueChange={(tab) =>
          router.replace(
            tab === 'offers' ? '/clients?tab=offers' : '/clients',
            {
              scroll: false,
            }
          )
        }
      >
        <TabsList>
          <TabsTrigger value="clients" className="px-3">
            {t('tabs.clients')}
          </TabsTrigger>
          <TabsTrigger value="offers" className="px-3">
            {t('tabs.offers')}
          </TabsTrigger>
        </TabsList>
        {data ? (
          <>
            <TabsContent value="clients" className="pt-3">
              <ClientList clients={data.clients} today={data.account.today} />
            </TabsContent>
            <TabsContent value="offers" className="pt-3">
              <OfferList offers={data.offers} account={data.account} />
            </TabsContent>
          </>
        ) : hasFailed ? (
          <p role="alert" className="text-muted-foreground py-8 text-sm">
            {t('loadFailed')}
          </p>
        ) : (
          <Loader2 className="text-muted-foreground mx-auto my-12 size-6 animate-spin" />
        )}
      </Tabs>
    </div>
  );
}
