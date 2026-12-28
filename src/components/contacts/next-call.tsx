'use client';

import { useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import {
  nextAppointment,
  type Appointment,
} from '@/lib/calendar/next-appointment';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

/** The call this contact has ahead. Nothing when there is none. */
export function NextCall({
  contactId,
  className,
}: {
  contactId: string;
  className?: string;
}) {
  const [call, setCall] = useState<Appointment | null>(null);
  useEffect(() => {
    let cancelled = false;
    nextAppointment(createClient(), contactId)
      .catch((err) => {
        console.error('[next call] not loaded:', err);
        return null;
      })
      .then((next) => {
        if (!cancelled) setCall(next);
      });
    return () => {
      cancelled = true;
    };
  }, [contactId]);
  return call && <CallLine call={call} className={className} />;
}

export function CallLine({
  call,
  className,
}: {
  call: Appointment;
  className?: string;
}) {
  const t = useTranslations('Contacts.nextCall');
  const format = useFormatter();
  const time = format.dateTime(new Date(call.starts_at), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <div className={cn('flex gap-2 text-left text-sm', className)}>
      <CalendarDays className="text-primary mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">
        <p className="text-foreground">{t('title', { time })}</p>
        {call.status === 'requested' && (
          <p className="text-muted-foreground text-xs">{t('unconfirmed')}</p>
        )}
      </div>
    </div>
  );
}
