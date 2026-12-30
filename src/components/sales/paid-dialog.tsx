'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Input } from '@/components/ui/input';
import { formatCents, withVat } from '@/lib/sales/money';
import { splitPrice } from '@/lib/sales/payments';
import type { OfferRow } from '@/lib/sales/queries';
import { ConfirmDialog } from './confirm-dialog';
import { Field, Problem } from './field';
import { useSave } from './use-save';

/** The first instalment is in: from that day they are a client. */
export function PaidDialog({
  offer,
  today,
  onClose,
  onPaid,
  onRefused,
}: {
  offer: OfferRow;
  today: string;
  onClose: () => void;
  onPaid: () => Promise<void>;
  onRefused: () => Promise<void>;
}) {
  const t = useTranslations('Sales.offers');
  const [paidOn, setPaidOn] = useState(today);
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);

  const { price_cents, installments, vat_rate, currency } = offer;
  const [first] = splitPrice(price_cents, installments);
  const amount = formatCents(withVat(first, vat_rate), currency);

  async function handleConfirm() {
    setProblem('');
    const isDone = await save('POST', `/api/offers/${offer.id}/paid`, {
      paid_on: paidOn,
      updated_at: offer.updated_at,
    });
    if (!isDone) return void onRefused();
    toast.success(t('paid.done'));
    onClose();
    await onPaid();
  }

  return (
    <ConfirmDialog
      title={
        installments > 1
          ? t('paid.titleFirst', { amount })
          : t('paid.title', { amount })
      }
      text={t('paid.text')}
      action={t('paid.confirm')}
      isSaving={isSaving}
      onConfirm={handleConfirm}
      onClose={onClose}
    >
      <Field label={t('paid.day')}>
        {(field) => (
          <Input
            {...field}
            type="date"
            max={today}
            value={paidOn}
            onChange={(e) => setPaidOn(e.target.value)}
          />
        )}
      </Field>
      {!offer.signed_at && (
        <p className="text-muted-foreground text-sm">{t('paid.unsigned')}</p>
      )}
      <Problem>{problem}</Problem>
    </ConfirmDialog>
  );
}
