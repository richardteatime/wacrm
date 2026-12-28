'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CalendarX2, Loader2 } from 'lucide-react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useCan } from '@/hooks/use-can';
import type { MissedCallPlan } from '@/lib/ai/lead-agent/missed-call';
import {
  currentAppointment,
  type Appointment,
} from '@/lib/calendar/next-appointment';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

/** "Tue, Jan 12, 10:00 AM" */
function useCallTime() {
  const format = useFormatter();
  return (at: string) =>
    format.dateTime(new Date(at), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
}

/**
 * The call with this contact: the next one, or the last of these days, to
 * say that they did not show up. Nothing when there is none.
 */
export function ContactCall({
  contactId,
  version,
  onChange,
  ...look
}: {
  contactId: string;
  /** Loads it again whenever it changes. */
  version?: string | null;
  /** Something happened to the call, and to the contact's tags with it. */
  onChange?: () => void;
  /** Across the top of the chat rather than inside a panel. */
  inThread?: boolean;
  className?: string;
}) {
  const [call, setCall] = useState<Appointment | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    let cancelled = false;
    currentAppointment(createClient(), contactId)
      .then((found) => {
        if (!cancelled) setCall(found);
      })
      .catch((err) => console.error('[contact call] not loaded:', err));
    return () => {
      cancelled = true;
    };
  }, [contactId, version, changes]);

  const handleChange = useCallback(() => {
    setChanges((n) => n + 1);
    onChange?.();
  }, [onChange]);
  return call && <CallLine call={call} onChange={handleChange} {...look} />;
}

export function CallLine({
  call,
  onChange,
  inThread = false,
  className,
}: {
  call: Appointment;
  onChange: () => void;
  inThread?: boolean;
  className?: string;
}) {
  const t = useTranslations('Contacts.call');
  const canSend = useCan('send-messages');
  const callTime = useCallTime();
  // The button comes up by itself when the time comes.
  const now = useNow({ updateInterval: 60_000 });
  const isMissed = call.status === 'no_show';
  const canMark =
    canSend && call.status === 'booked' && new Date(call.starts_at) <= now;
  const Icon = isMissed ? CalendarX2 : CalendarDays;
  return (
    <div
      className={cn(
        'flex text-left',
        inThread
          ? 'border-border bg-muted flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2 text-xs sm:px-4'
          : 'flex-col items-start gap-2 text-sm',
        className
      )}
    >
      {/* The basis sends the button to its own line in a narrow thread. */}
      <div className={cn('flex min-w-0 gap-2', inThread && 'flex-1 basis-48')}>
        <Icon
          className={cn(
            'mt-0.5 shrink-0',
            inThread ? 'size-3.5' : 'size-4',
            isMissed ? 'text-muted-foreground' : 'text-primary'
          )}
        />
        <div className="min-w-0">
          <p className="text-foreground">
            {t(isMissed ? 'missed' : 'title', {
              time: callTime(call.starts_at),
            })}
          </p>
          {call.status === 'requested' && (
            <p className="text-muted-foreground text-xs">{t('unconfirmed')}</p>
          )}
        </div>
      </div>
      {canMark && <MissedButton callId={call.id} onChange={onChange} />}
    </div>
  );
}

/** Says what it will set off, then does it. */
function MissedButton({
  callId,
  onChange,
}: {
  callId: string;
  onChange: () => void;
}) {
  const t = useTranslations('Contacts.call');
  const callTime = useCallTime();
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [plan, setPlan] = useState<MissedCallPlan | null>(null);

  /** The answer, or null once they know what went wrong. */
  async function request(method: 'GET' | 'POST') {
    try {
      const res = await fetch(`/api/appointments/${callId}/missed`, { method });
      const body = await res.json();
      if (res.ok) return body;
      toast.error(body.error ?? t('failed'));
      // Somebody may have moved it, or marked it already.
      onChange();
    } catch {
      toast.error(t('failed'));
    }
    return null;
  }

  async function ask() {
    setPlan(null);
    setAsking(true);
    const answer = await request('GET');
    if (answer) setPlan(answer);
    else setAsking(false);
  }

  async function mark() {
    setSaving(true);
    const isDone = await request('POST');
    setSaving(false);
    setAsking(false);
    if (!isDone) return;
    toast.success(t('done'));
    onChange();
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={ask}>
        {t('mark')}
      </Button>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => !saving && setAsking(open)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription aria-busy={!plan}>
              {plan ? (
                planText(plan, t, callTime)
              ) : (
                <Loader2 className="size-4 animate-spin" />
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>
              {t('cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={mark} disabled={!plan || saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {t('action')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Who writes to the contact, and when. */
export function planText(
  plan: MissedCallPlan,
  t: ReturnType<typeof useTranslations<'Contacts.call'>>,
  callTime: (at: string) => string
): string {
  if (!plan.by) return t(plan.why ?? 'other');
  const who =
    plan.by === 'template'
      ? t('template', { template: plan.template })
      : t('agent');
  const when = plan.at ? t('later', { time: callTime(plan.at) }) : t('now');
  return `${who} ${when}`;
}
