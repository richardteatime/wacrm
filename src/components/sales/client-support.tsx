import { useTranslations } from 'next-intl';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { isOver } from '@/lib/sales/clients';
import { longDay } from '@/lib/sales/days';
import type { ClientCard } from './client-view';
import { DayBar } from './day-bar';

/** The days by their side, once what they bought is delivered. */
export function ClientSupport({
  client: { package: sold, status },
  overview: { support },
}: ClientCard) {
  const t = useTranslations('Sales.client.support');
  const { support_days, delivery_days } = sold;
  if (support_days === null || isOver(status)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {support
            ? t('period', {
                from: longDay(support.from),
                until: longDay(support.until),
              })
            : t(delivery_days === null ? 'fromCall' : 'fromDelivery', {
                count: support_days,
              })}
        </CardDescription>
      </CardHeader>
      {support && (
        <CardContent className="space-y-3">
          <p className="text-foreground text-lg font-semibold tabular-nums">
            {support.left < 0 ? t('ended') : t('left', { count: support.left })}
          </p>
          <DayBar total={support_days} done={support_days - support.left} />
        </CardContent>
      )}
    </Card>
  );
}
