'use client';

import { useState } from 'react';
import { format as formatDate } from 'date-fns';
import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { zonedDayKey } from '@/lib/ai/usage-days';
import type { ClientCall } from '@/lib/sales/calls';
import { isOver, type CallStatus } from '@/lib/sales/clients';
import { shortDay, type Day } from '@/lib/sales/days';
import { cn } from '@/lib/utils';
import type { ClientCard } from './client-view';
import { Field } from './field';
import { DayInput, SavedText } from './saved-fields';
import { useCallTime } from './use-call-time';

/** The calls in the package: when they are, and what has become of them. */
export function ClientCalls({
  client,
  overview: { calls, next },
  account,
  isLocked,
  change,
}: ClientCard) {
  const t = useTranslations('Sales.client.calls');
  const [open, setOpen] = useState<number | null>(next?.number ?? null);
  if (calls.length === 0) return null;
  const held = calls.filter(({ status }) => status === 'held').length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {t('count', { held, total: calls.length })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Accordion
          value={open === null ? [] : [open]}
          onValueChange={([number]) => setOpen(number ?? null)}
        >
          {calls.map((call) => (
            <AccordionItem key={call.number} value={call.number}>
              <AccordionTrigger className="min-h-12 items-center gap-3">
                <Mark call={call} isNext={call.number === next?.number} />
                <span className="min-w-0 flex-1">
                  <span className="block">{call.title}</span>
                  {(call.status !== 'open' ||
                    call.starts_at !== null ||
                    !isOver(client.status)) && (
                    <When call={call} today={account.today} />
                  )}
                </span>
              </AccordionTrigger>
              <AccordionContent className="space-y-5 pt-2 pb-6 sm:pl-10">
                <CallDetails
                  call={call}
                  account={account}
                  isLocked={isLocked}
                  onChange={(body) => change(body, `/calls/${call.number}`)}
                />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </CardContent>
    </Card>
  );
}

/** Its number, until it is over. */
function Mark({ call, isNext }: { call: ClientCall; isNext: boolean }) {
  const { status, number } = call;
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums',
        isNext
          ? 'bg-primary text-primary-foreground'
          : 'bg-muted text-muted-foreground'
      )}
    >
      {status === 'held' ? (
        <Check className="size-3.5" />
      ) : status === 'missed' ? (
        <X className="size-3.5" />
      ) : (
        number
      )}
    </span>
  );
}

function When({ call, today }: { call: ClientCall; today: Day }) {
  const t = useTranslations('Sales.client.calls');
  const timeOf = useCallTime(today);
  const { status, closed_on } = call;
  return (
    <span className="text-muted-foreground block text-xs font-normal tabular-nums">
      {status === 'open'
        ? timeOf(call)
        : t(status, { day: shortDay(closed_on!) })}
    </span>
  );
}

function CallDetails({
  call,
  account: { today, timeZone },
  isLocked,
  onChange,
}: {
  call: ClientCall;
  account: ClientCard['account'];
  isLocked: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const t = useTranslations('Sales.client.calls');
  const { status, starts_at, closed_on } = call;

  /** On the day it was booked for, unless that is still to come. */
  function close(as: CallStatus) {
    const booked = starts_at && zonedDayKey(new Date(starts_at), timeZone);
    void onChange({
      status: as,
      closed_on: booked && booked < today ? booked : today,
      // Kept, or the calendar would give the same booking to the next call.
      starts_at,
    });
  }

  return (
    <>
      {status === 'open' ? (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-4">
          <StartInput
            key={starts_at}
            start={starts_at}
            isBooked={call.is_booked}
            isLocked={isLocked}
            onSave={(start) => onChange({ starts_at: start })}
          />
          <div className="flex gap-2">
            <Button disabled={isLocked} onClick={() => close('held')}>
              <Check className="size-4" />
              {t('markHeld')}
            </Button>
            <Button
              variant="outline"
              disabled={isLocked}
              onClick={() => close('missed')}
            >
              <X className="size-4" />
              {t('markMissed')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t(`${status}On`)}>
            {(field) => (
              <DayInput
                {...field}
                className="w-44"
                max={today}
                value={closed_on!}
                disabled={isLocked}
                onSave={(day) => onChange({ closed_on: day })}
              />
            )}
          </Field>
          <Button
            variant="ghost"
            disabled={isLocked}
            onClick={() => onChange({ status: 'open' })}
          >
            {t('reopen')}
          </Button>
        </div>
      )}

      {(['agenda', 'bring', 'homework'] as const).map(
        (key) =>
          call[key] && (
            <div key={key}>
              <h4 className="text-foreground font-medium">{t(key)}</h4>
              <p className="text-muted-foreground mt-1 max-w-prose leading-relaxed whitespace-pre-line">
                {call[key]}
              </p>
            </div>
          )
      )}
      <SavedText
        label={t('notes')}
        value={call.notes ?? ''}
        isLong
        disabled={isLocked}
        onSave={(notes) => onChange({ notes })}
      />
    </>
  );
}

const toInput = (at: string | null) =>
  at ? formatDate(new Date(at), "yyyy-MM-dd'T'HH:mm") : '';

/** Day and time, on the clock of whoever types them. */
function StartInput({
  start,
  isBooked,
  isLocked,
  onSave,
}: {
  start: string | null;
  isBooked: boolean;
  isLocked: boolean;
  onSave: (start: string | null) => Promise<boolean>;
}) {
  const t = useTranslations('Sales.client.calls');
  const tSales = useTranslations('Sales');
  const [value, setValue] = useState(() => toInput(start));
  const isDirty = value !== toInput(start);
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(value ? new Date(value).toISOString() : null);
      }}
    >
      <Field label={isBooked ? t('startsBooked') : t('starts')}>
        {(field) => (
          <Input
            {...field}
            type="datetime-local"
            className="w-56"
            value={value}
            disabled={isLocked}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </Field>
      {isDirty && (
        <Button type="submit" variant="secondary" disabled={isLocked}>
          {tSales('save')}
        </Button>
      )}
    </form>
  );
}
