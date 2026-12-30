'use client';

import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { addDays } from '@/lib/sales/days';
import { formatCents, withVat } from '@/lib/sales/money';
import { BUYER_KEYS, type Buyer } from '@/lib/sales/offers';
import {
  INSTALLMENT_CHOICES,
  INSTALLMENT_DAYS,
  splitPrice,
} from '@/lib/sales/payments';
import type { ContactSales, OfferRow } from '@/lib/sales/queries';
import type { Contact } from '@/types';
import { Field, Problem } from './field';
import { useSave } from './use-save';

/** The package as it already is in the offer. */
const SAME = 'same';

/** What the CRM knows of who buys. */
function buyerFrom(contact: Contact): Buyer {
  const digits = contact.phone.replace(/\D/g, '');
  return {
    name: contact.name ?? '',
    tax_id: '',
    address: '',
    email: contact.email ?? '',
    phone: digits && `+${digits}`,
  };
}

const toPrice = (cents: number) => String(cents / 100);

/** A new offer, or one to change until it is signed. */
export function OfferDialog({
  contact,
  sales,
  offer,
  onClose,
  onSaved,
  onRefused,
}: {
  contact: Contact;
  sales: ContactSales;
  offer?: OfferRow;
  onClose: () => void;
  onSaved: () => Promise<void>;
  /** It may have been signed in the meantime. */
  onRefused?: () => Promise<void>;
}) {
  const t = useTranslations('Sales.offer');
  const tSales = useTranslations('Sales');
  const tBuyer = useTranslations('Offer.fields');
  const { packages, settings, account } = sales;
  const { today, currency } = account;

  const [packageId, setPackageId] = useState(offer ? SAME : packages[0].id);
  const [price, setPrice] = useState(() =>
    toPrice(offer?.price_cents ?? packages[0].price_cents)
  );
  const [installments, setInstallments] = useState(offer?.installments ?? 1);
  const [validUntil, setValidUntil] = useState(
    // One that has expired starts again from today.
    offer && offer.valid_until >= today
      ? offer.valid_until
      : addDays(today, settings.offer_days)
  );
  const [message, setMessage] = useState(offer?.message ?? '');
  const [paymentUrl, setPaymentUrl] = useState(
    (offer ? offer.payment_url : settings.payment_url) ?? ''
  );
  const [buyer, setBuyer] = useState(() => offer?.buyer ?? buyerFrom(contact));
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);

  const cents = price.trim() ? Math.round(Number(price) * 100) : null;
  const vat = settings.vat_rate;
  const money = (amount: number) => formatCents(withVat(amount, vat), currency);

  function choosePackage(id: string) {
    setPackageId(id);
    const chosen = packages.find((pack) => pack.id === id);
    setPrice(toPrice(chosen?.price_cents ?? offer!.price_cents));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setProblem('');
    const isDone = await save(
      offer ? 'PATCH' : 'POST',
      offer ? `/api/offers/${offer.id}` : '/api/offers',
      {
        contact_id: contact.id,
        package_id: packageId === SAME ? undefined : packageId,
        price_cents: cents,
        installments,
        valid_until: validUntil,
        message,
        payment_url: paymentUrl,
        buyer,
      }
    );
    if (!isDone) return void onRefused?.();
    toast.success(offer ? tSales('saved') : t('created'));
    onClose();
    await onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {offer ? t('titleEdit', { number: offer.number }) : t('title')}
          </DialogTitle>
          <DialogDescription>
            {offer?.sent_at ? t('descriptionSent') : t('description')}
          </DialogDescription>
        </DialogHeader>
        <form id="offer" onSubmit={handleSubmit} className="space-y-5 py-1">
          <Field label={t('package')}>
            {({ id }) => (
              <Select
                value={packageId}
                onValueChange={(value) => value && choosePackage(value)}
              >
                <SelectTrigger id={id} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {offer && (
                    <SelectItem value={SAME}>
                      {t('same', { name: offer.package.name })}
                    </SelectItem>
                  )}
                  {packages.map((pack) => (
                    <SelectItem key={pack.id} value={pack.id}>
                      {pack.content.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>

          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            <Field
              label={t('price', { currency })}
              hint={
                cents !== null && vat > 0
                  ? t('withVat', { amount: money(cents) })
                  : undefined
              }
            >
              {(field) => (
                <Input
                  {...field}
                  type="number"
                  inputMode="decimal"
                  required
                  min={0}
                  step="0.01"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              )}
            </Field>
            <Field label={t('payment')}>
              {({ id }) => (
                <Select
                  value={installments}
                  onValueChange={(value) => value && setInstallments(value)}
                >
                  <SelectTrigger id={id} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INSTALLMENT_CHOICES.map((count) => (
                      <SelectItem key={count} value={count}>
                        {count === 1 ? t('once') : t('installments', { count })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>
          {cents !== null && installments > 1 && (
            <ul className="text-muted-foreground -mt-2 text-xs tabular-nums">
              {splitPrice(cents, installments).map((amount, i) => (
                <li key={i}>
                  {i === 0
                    ? t('first', { amount: money(amount) })
                    : t('later', {
                        amount: money(amount),
                        days: i * INSTALLMENT_DAYS,
                      })}
                </li>
              ))}
            </ul>
          )}

          <Field label={t('validUntil')}>
            {(field) => (
              <Input
                {...field}
                type="date"
                required
                min={today}
                className="sm:max-w-48"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('message')} hint={t('messageHint')}>
            {(field) => (
              <Textarea
                {...field}
                rows={3}
                maxLength={2000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('paymentUrl')} hint={t('paymentUrlHint')}>
            {(field) => (
              <Input
                {...field}
                inputMode="url"
                autoComplete="off"
                placeholder="https://"
                value={paymentUrl}
                onChange={(e) => setPaymentUrl(e.target.value)}
              />
            )}
          </Field>

          <details>
            <summary className="text-foreground cursor-pointer font-medium">
              {t('buyer')}
            </summary>
            <p className="text-muted-foreground mt-1 text-xs">
              {t('buyerHint')}
            </p>
            <div className="mt-4 space-y-5">
              {BUYER_KEYS.map((key) => (
                <Field key={key} label={tBuyer(key)}>
                  {(field) => (
                    <Input
                      {...field}
                      maxLength={300}
                      value={buyer[key]}
                      onChange={(e) =>
                        setBuyer({ ...buyer, [key]: e.target.value })
                      }
                    />
                  )}
                </Field>
              ))}
            </div>
          </details>
          <Problem>{problem}</Problem>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSaving}>
            {tSales('cancel')}
          </Button>
          <Button type="submit" form="offer" disabled={isSaving}>
            {isSaving && <Loader2 className="size-4 animate-spin" />}
            {offer ? tSales('save') : t('create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
