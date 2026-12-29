'use client';

import { useId } from 'react';
import { CircleCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { isOver } from '@/lib/sales/clients';
import { daysBetween, longDay } from '@/lib/sales/days';
import { cn } from '@/lib/utils';
import type { ClientCard } from './client-view';
import { DayBar } from './day-bar';
import { Field } from './field';
import { DayInput, SavedText } from './saved-fields';

/** The days to deliver what they have bought, and what they depend on. */
export function ClientDelivery({
  client,
  overview: { clock },
  account: { today },
  isLocked,
  change,
}: ClientCard) {
  const t = useTranslations('Sales.client.delivery');
  const { package: sold, delivered_on, delay_days } = client;
  if (clock.state === 'none') return null;
  const what = sold.delivery || t('title');
  const total = sold.delivery_days! + delay_days;
  const hasStopped = isOver(client.status) && !delivered_on;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{what}</CardTitle>
        <CardDescription>
          {t('rule', { count: sold.delivery_days! })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {hasStopped ? (
          <Big>{t('stopped')}</Big>
        ) : (
          <Countdown clock={clock} total={total} sold={sold} />
        )}

        {sold.accesses.length > 0 && (
          <div>
            <h3 className="text-foreground font-medium">{t('accesses')}</h3>
            <ul className="mt-1">
              {sold.accesses.map((access) => (
                <Access
                  key={access}
                  name={access}
                  given={client.accesses[access]}
                  today={today}
                  isLocked={isLocked}
                  onChange={(given_on) => change({ access, given_on })}
                />
              ))}
            </ul>
          </div>
        )}

        <Delay
          key={delay_days}
          days={delay_days}
          isLocked={isLocked}
          onSave={(days) => change({ delay_days: days })}
        />

        <div className="border-border space-y-4 border-t pt-5">
          {delivered_on ? (
            <div className="flex flex-wrap items-end gap-3">
              <Field label={t('deliveredOn')}>
                {(field) => (
                  <DayInput
                    {...field}
                    className="w-44"
                    max={today}
                    value={delivered_on}
                    disabled={isLocked}
                    onSave={(day) => change({ delivered_on: day })}
                  />
                )}
              </Field>
              <Button
                variant="ghost"
                disabled={isLocked}
                onClick={() => change({ delivered_on: null })}
              >
                {t('undo')}
              </Button>
            </div>
          ) : (
            <Button
              variant={
                clock.state === 'waiting' || hasStopped ? 'outline' : 'default'
              }
              disabled={isLocked}
              onClick={() => change({ delivered_on: today })}
            >
              <CircleCheck className="size-4" />
              {t('done')}
            </Button>
          )}
          <SavedText
            label={t('url')}
            value={client.delivery_url ?? ''}
            inputMode="url"
            placeholder="https://"
            disabled={isLocked}
            onSave={(delivery_url) => change({ delivery_url })}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function Countdown({
  clock,
  total,
  sold,
}: {
  clock: Exclude<ClientCard['overview']['clock'], { state: 'none' }>;
  total: number;
  sold: ClientCard['client']['package'];
}) {
  const t = useTranslations('Sales.client.delivery');
  switch (clock.state) {
    case 'waiting': {
      const first = sold.calls.find((call) => call.anchor === 'start');
      const missing = [
        ...(clock.call ? [first?.title ?? t('firstCall')] : []),
        ...clock.accesses,
      ];
      return (
        <div>
          <Big>{t('waiting')}</Big>
          <p className="text-muted-foreground mt-1">
            {t('waitingFor', { count: missing.length })}
          </p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5">
            {missing.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        </div>
      );
    }
    case 'running':
      return (
        <div>
          <Big>{t('left', { count: clock.left })}</Big>
          <p className="text-muted-foreground mt-1 mb-4">
            {t('due', { from: longDay(clock.from), due: longDay(clock.due) })}
          </p>
          <DayBar total={total} done={total - clock.left} />
        </div>
      );
    case 'late':
      return (
        <div>
          <Big isLate>{t('late', { count: clock.late })}</Big>
          <p className="text-muted-foreground mt-1 mb-4">
            {t('wasDue', {
              from: longDay(clock.from),
              due: longDay(clock.due),
            })}
          </p>
          <DayBar total={total} done={total} isLate />
        </div>
      );
    case 'delivered': {
      const late = clock.due ? daysBetween(clock.due, clock.on) : 0;
      return (
        <div>
          <Big>{t('delivered', { day: longDay(clock.on) })}</Big>
          {clock.due && (
            <p className="text-muted-foreground mt-1">
              {late > 0
                ? t('deliveredLate', { count: late, due: longDay(clock.due) })
                : t('deliveredInTime', { due: longDay(clock.due) })}
            </p>
          )}
        </div>
      );
    }
  }
}

function Big({
  isLate = false,
  children,
}: {
  isLate?: boolean;
  children: string;
}) {
  return (
    <p
      className={cn(
        'text-2xl font-semibold tracking-tight tabular-nums',
        isLate ? 'text-destructive' : 'text-foreground'
      )}
    >
      {children}
    </p>
  );
}

function Access({
  name,
  given,
  today,
  isLocked,
  onChange,
}: {
  name: string;
  given: string | undefined;
  today: string;
  isLocked: boolean;
  onChange: (givenOn: string | null) => Promise<boolean>;
}) {
  const t = useTranslations('Sales.client.delivery');
  const id = useId();
  return (
    <li className="border-border flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b py-1.5 last:border-0">
      <span className="flex min-w-0 items-center gap-2.5">
        <Checkbox
          id={id}
          checked={Boolean(given)}
          disabled={isLocked}
          onCheckedChange={(isGiven) => void onChange(isGiven ? today : null)}
        />
        <label htmlFor={id} className="cursor-pointer py-1.5">
          {name}
        </label>
      </span>
      {given && (
        <DayInput
          aria-label={t('givenOn', { name })}
          className="w-36"
          max={today}
          value={given}
          disabled={isLocked}
          onSave={onChange}
        />
      )}
    </li>
  );
}

function Delay({
  days,
  isLocked,
  onSave,
}: {
  days: number;
  isLocked: boolean;
  onSave: (days: number) => Promise<boolean>;
}) {
  const t = useTranslations('Sales.client.delivery');
  const step = (by: number) => () => void onSave(days + by);
  return (
    <Field label={t('delay')} hint={t('delayHint')}>
      {(field) => (
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label={t('delayLess')}
            disabled={isLocked || days === 0}
            onClick={step(-1)}
          >
            −
          </Button>
          <Input
            {...field}
            readOnly
            value={days}
            className="w-14 text-center tabular-nums"
          />
          <Button
            variant="outline"
            size="icon"
            aria-label={t('delayMore')}
            disabled={isLocked}
            onClick={step(1)}
          >
            +
          </Button>
        </div>
      )}
    </Field>
  );
}
