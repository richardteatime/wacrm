'use client';

import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { isOver } from '@/lib/sales/clients';
import { formatCents, withVat } from '@/lib/sales/money';
import type { ClientCard } from './client-view';
import { Field } from './field';
import { DayInput } from './saved-fields';

export function ClientPayments({
  client: { payments, offer, status },
  account: { today },
  isLocked,
  change,
}: ClientCard) {
  const t = useTranslations('Sales.client.payments');
  const money = (cents: number) =>
    formatCents(withVat(cents, offer.vat_rate), offer.currency);
  const total = payments.reduce((sum, one) => sum + one.amount_cents, 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription className="tabular-nums">
          {offer.vat_rate > 0
            ? t('totalWithVat', { amount: money(total) })
            : t('total', { amount: money(total) })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-border divide-y">
          {payments.map(({ number, amount_cents, due_on, paid_on }) => {
            const save = (body: unknown) => change(body, `/payments/${number}`);
            const isLate = !paid_on && due_on < today && !isOver(status);
            return (
              <li key={number} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-foreground font-medium">
                    {payments.length > 1
                      ? t('number', { number, total: payments.length })
                      : t('single')}
                  </p>
                  <p className="tabular-nums">{money(amount_cents)}</p>
                </div>
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <Field label={t(paid_on ? 'paidOn' : 'dueOn')}>
                    {(field) => (
                      <DayInput
                        {...field}
                        key={paid_on ? 'paid' : 'due'}
                        className="w-40"
                        max={paid_on ? today : undefined}
                        value={paid_on ?? due_on}
                        disabled={isLocked}
                        aria-invalid={isLate}
                        onSave={(day) =>
                          save(paid_on ? { paid_on: day } : { due_on: day })
                        }
                      />
                    )}
                  </Field>
                  {paid_on ? (
                    // Without the first they would not be a client at all,
                    // which is undone as a whole.
                    number > 1 && (
                      <Button
                        variant="ghost"
                        disabled={isLocked}
                        onClick={() => save({ paid_on: null })}
                      >
                        {t('undo')}
                      </Button>
                    )
                  ) : (
                    <Button
                      variant={isLate ? 'default' : 'outline'}
                      disabled={isLocked}
                      onClick={() => save({ paid_on: today })}
                    >
                      {t('markPaid')}
                    </Button>
                  )}
                </div>
                {isLate && (
                  <p className="text-status-critical text-xs">{t('late')}</p>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
