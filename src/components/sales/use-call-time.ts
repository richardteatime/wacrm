import { useFormatter, useNow, useTranslations } from 'next-intl';
import type { ClientCall } from '@/lib/sales/calls';
import { shortDay, type Day } from '@/lib/sales/days';

/** When a call is that is still to be held, or by when to book it. */
export function useCallTime(today: Day) {
  const t = useTranslations('Sales.client.calls');
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return ({ starts_at, due_on, is_estimate }: ClientCall): string => {
    if (starts_at) {
      const time = format.dateTime(new Date(starts_at), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      return new Date(starts_at) > now ? time : t('over', { time });
    }
    const day = shortDay(due_on);
    if (is_estimate) return t('toBookAround', { day });
    return due_on < today ? t('wasToBook', { day }) : t('toBook', { day });
  };
}
