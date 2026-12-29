'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { priceText } from '@/lib/sales/offer-text';
import type { Package } from '@/lib/sales/packages';
import { loadPackages } from '@/lib/sales/queries';
import { loadSalesSettings, type SalesSettings } from '@/lib/sales/settings';
import { createClient } from '@/lib/supabase/client';
import { ContractSettings } from './contract-settings';
import { PackageEditor } from './package-editor';
import { SettingsPanelHead } from './settings-panel-head';

/** What is sold, who sells it, and the contract people sign. */
export function OffersSettings() {
  const { accountId, canEditSettings, defaultCurrency, profileLoading } =
    useAuth();
  const t = useTranslations('Settings.offers');
  const [packages, setPackages] = useState<Package[]>([]);
  const [settings, setSettings] = useState<SalesSettings | null>(null);
  const [editing, setEditing] = useState<Package | 'new' | null>(null);

  const load = useCallback(async () => {
    if (!accountId || !canEditSettings) return;
    const db = createClient();
    try {
      const [found, saved] = await Promise.all([
        loadPackages(db),
        loadSalesSettings(db, accountId),
      ]);
      setPackages(found);
      setSettings(saved);
    } catch (err) {
      console.error('[sales] settings not loaded:', err);
      toast.error(t('loadFailed'));
    }
  }, [accountId, canEditSettings, t]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (!canEditSettings && !profileLoading) {
    return (
      <section className="animate-in fade-in-50 max-w-2xl duration-200">
        <SettingsPanelHead title={t('title')} description={t('description')} />
        <p className="text-muted-foreground text-sm">{t('adminOnlyHint')}</p>
      </section>
    );
  }

  return (
    <section className="animate-in fade-in-50 max-w-3xl duration-200">
      {editing && (
        <PackageEditor
          pack={editing === 'new' ? null : editing}
          currency={defaultCurrency}
          onDone={(hasChanged) => {
            setEditing(null);
            if (hasChanged) void load();
          }}
        />
      )}
      {/* Kept while a package is edited, with what has been typed so far. */}
      <div hidden={editing !== null}>
        <SettingsPanelHead title={t('title')} description={t('description')} />
        {settings ? (
          <div className="space-y-4">
            <PackageList
              packages={packages}
              currency={defaultCurrency}
              vatRate={settings.vat_rate}
              onEdit={setEditing}
            />
            <ContractSettings
              saved={settings}
              sample={packages.find((pack) => pack.is_active) ?? packages[0]}
              currency={defaultCurrency}
              onSaved={setSettings}
            />
          </div>
        ) : (
          <Loader2 className="text-muted-foreground size-5 animate-spin" />
        )}
      </div>
    </section>
  );
}

function PackageList({
  packages,
  currency,
  vatRate,
  onEdit,
}: {
  packages: Package[];
  currency: string;
  vatRate: number;
  onEdit: (pack: Package | 'new') => void;
}) {
  const t = useTranslations('Settings.offers');
  const tOffer = useTranslations('Offer');
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('packages')}</CardTitle>
        <CardDescription>{t('packagesDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {packages.length === 0 ? (
          <p className="text-muted-foreground">{t('noPackages')}</p>
        ) : (
          <ul className="divide-border divide-y">
            {packages.map((pack) => {
              const { name, delivery, delivery_days, support_days, calls } =
                pack.content;
              const facts = [
                delivery_days !== null &&
                  `${delivery || tOffer('delivery')}: ${tOffer('days', { count: delivery_days })}`,
                support_days !== null &&
                  `${t('package.supportDays')}: ${support_days}`,
                calls.length > 0 && tOffer('calls', { count: calls.length }),
              ];
              return (
                <li
                  key={pack.id}
                  className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="text-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                      {name}
                      {!pack.is_active && (
                        <Badge variant="outline">{t('notForSale')}</Badge>
                      )}
                    </p>
                    <p className="mt-0.5 tabular-nums">
                      {priceText({
                        price_cents: pack.price_cents,
                        vat_rate: vatRate,
                        currency,
                        installments: 1,
                      })}
                    </p>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      {facts.filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onEdit(pack)}
                    aria-label={t('editPackage', { name })}
                  >
                    {t('edit')}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <Button variant="outline" onClick={() => onEdit('new')}>
          <Plus className="size-4" />
          {t('package.new')}
        </Button>
      </CardContent>
    </Card>
  );
}
