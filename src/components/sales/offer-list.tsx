import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { zonedDayKey } from '@/lib/ai/usage-days';
import type { SalesAccount } from '@/lib/sales/account';
import { shortDay } from '@/lib/sales/days';
import { priceText } from '@/lib/sales/offer-text';
import { offerPath, offerStatus } from '@/lib/sales/offers';
import type { OfferRow } from '@/lib/sales/queries';
import { OfferBadge } from './badges';
import { Empty } from './client-list';

/** The latest offers. What can be done about one is next to its contact. */
export function OfferList({
  offers,
  account: { today, timeZone },
}: {
  offers: OfferRow[];
  account: SalesAccount;
}) {
  const t = useTranslations('Sales.clients');
  if (offers.length === 0) {
    return (
      <Empty>
        {t('noOffers')}{' '}
        <Link
          href="/contacts"
          className="text-primary underline-offset-4 hover:underline"
        >
          {t('toContacts')}
        </Link>
      </Empty>
    );
  }
  return (
    <div className="bg-card ring-foreground/10 overflow-hidden rounded-xl ring-1">
      <ul className="divide-border divide-y">
        {offers.map((offer) => {
          const { contact, buyer } = offer;
          const last =
            offer.cancelled_at ??
            offer.withdrawn_at ??
            offer.signed_at ??
            offer.declined_at ??
            offer.viewed_at ??
            offer.sent_at ??
            offer.created_at;
          return (
            <li key={offer.id}>
              <Link
                href={
                  contact
                    ? `/contacts/${contact.id}?tab=offers`
                    : offerPath(offer.token)
                }
                className="hover:bg-muted/50 focus-visible:ring-ring/50 flex items-start justify-between gap-4 px-4 py-3.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset"
              >
                <div className="min-w-0">
                  <p className="text-foreground truncate font-medium">
                    {contact?.name || buyer.name || contact?.phone}
                  </p>
                  <p className="text-muted-foreground text-xs tabular-nums">
                    {offer.number} · {offer.package.name} · {priceText(offer)}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <OfferBadge
                    status={offerStatus(offer, today, offer.client !== null)}
                  />
                  <p className="text-muted-foreground mt-1 text-xs tabular-nums">
                    {shortDay(zonedDayKey(new Date(last), timeZone))}
                  </p>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
