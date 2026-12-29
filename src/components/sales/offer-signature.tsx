'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatCents, withVat } from '@/lib/sales/money';
import type { OfferView } from '@/lib/sales/offer-page';
import type { Buyer, BuyerField } from '@/lib/sales/offers';
import { cn } from '@/lib/utils';
import type { OfferReply } from './offer-page';

const INPUT: Record<BuyerField, { type?: string; autoComplete?: string }> = {
  name: { autoComplete: 'name' },
  tax_id: {},
  address: { autoComplete: 'street-address' },
  email: { type: 'email', autoComplete: 'email' },
  phone: { type: 'tel', autoComplete: 'tel' },
};
const WIDE: BuyerField[] = ['name', 'address'];

/** Who buys, what they accept, and the button that signs. */
export function OfferSignature({
  offer,
  buyer,
  onBuyer,
  isPreview,
  post,
  onDone,
}: {
  offer: OfferView;
  buyer: Buyer;
  onBuyer: (buyer: Buyer) => void;
  isPreview: boolean;
  post: (body: Record<string, unknown>) => Promise<OfferReply>;
  onDone: () => void;
}) {
  const t = useTranslations('Offer');
  const [accepts, setAccepts] = useState(false);
  const [approves, setApproves] = useState('');
  const [isDeclining, setIsDeclining] = useState(false);
  const [busy, setBusy] = useState<'sign' | 'decline' | null>(null);
  const [error, setError] = useState('');

  async function send(action: 'sign' | 'decline') {
    setBusy(action);
    setError('');
    try {
      const reply = await post({
        action,
        digest: offer.digest,
        buyer,
        accepts,
        approves,
      });
      if (!reply.error) return onDone();
      setError(reply.error);
      // They may have been reading something that is no longer so.
      const now = await post({ action: 'view' });
      if (now.offer?.digest !== offer.digest) {
        setAccepts(false);
        setApproves('');
      }
    } catch {
      setError(t('networkError'));
    } finally {
      setBusy(null);
      setIsDeclining(false);
    }
  }

  return (
    <form
      className="space-y-7"
      onSubmit={(event) => {
        event.preventDefault();
        void send('sign');
      }}
    >
      <p className="text-muted-foreground leading-relaxed">{t('signIntro')}</p>

      <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
        {offer.asks.map((field) => (
          <div
            key={field}
            className={cn('space-y-2', WIDE.includes(field) && 'sm:col-span-2')}
          >
            <Label htmlFor={`buyer-${field}`}>{t(`fields.${field}`)}</Label>
            <Input
              id={`buyer-${field}`}
              name={field}
              {...INPUT[field]}
              required
              maxLength={300}
              value={buyer[field]}
              onChange={(event) =>
                onBuyer({ ...buyer, [field]: event.target.value })
              }
              className="bg-card h-11 px-3 md:text-base"
            />
          </div>
        ))}
      </div>

      <label className="flex cursor-pointer gap-3 leading-relaxed">
        <input
          type="checkbox"
          required
          checked={accepts}
          onChange={(event) => setAccepts(event.target.checked)}
          className="accent-primary mt-1 size-5 shrink-0 cursor-pointer"
        />
        <span className="min-w-0">{t('accept', { number: offer.number })}</span>
      </label>

      <div className="max-w-sm">
        <p className="border-foreground/50 flex min-h-12 items-end border-b pb-1 font-serif text-2xl leading-tight break-words italic">
          {buyer.name}
        </p>
        <p className="text-muted-foreground mt-1.5 text-sm">
          {t('signatureLine')}
        </p>
      </div>

      {offer.clauses && (
        <div className="space-y-5">
          <p className="leading-relaxed whitespace-pre-line">{offer.clauses}</p>
          <div className="max-w-sm space-y-2">
            <Label htmlFor="approves" className="leading-snug">
              {t('approve')}
            </Label>
            <Input
              id="approves"
              name="approves"
              autoComplete="off"
              required
              maxLength={300}
              value={approves}
              onChange={(event) => setApproves(event.target.value)}
              className="bg-card h-12 px-3 font-serif text-xl italic md:text-xl"
            />
          </div>
        </div>
      )}

      <div className="space-y-4">
        <Recap offer={offer} />
        {error && (
          <p role="alert" className="text-destructive font-medium">
            {error}
          </p>
        )}
        <Button
          type="submit"
          className="h-12 w-full px-7 text-base sm:w-auto"
          disabled={isPreview || busy !== null}
        >
          {busy === 'sign' && <Loader2 className="animate-spin" />}
          {t(offer.price_cents > 0 ? 'submitToPay' : 'submit')}
        </Button>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {isPreview ? t('previewSign') : t('signNote')}
        </p>
      </div>

      {offer.status !== 'paid' && offer.status !== 'declined' && (
        <div className="border-border border-t pt-5">
          {isDeclining ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="mr-2">{t('declineAsk')}</p>
              <Button
                variant="outline"
                className="h-11 px-4 text-base"
                disabled={busy !== null}
                onClick={() => void send('decline')}
              >
                {busy === 'decline' && <Loader2 className="animate-spin" />}
                {t('declineYes')}
              </Button>
              <Button
                variant="ghost"
                className="h-11 px-4 text-base"
                disabled={busy !== null}
                onClick={() => setIsDeclining(false)}
              >
                {t('declineNo')}
              </Button>
            </div>
          ) : (
            <Button
              variant="link"
              className="text-muted-foreground h-11 px-0 text-base"
              disabled={isPreview || busy !== null}
              onClick={() => setIsDeclining(true)}
            >
              {t('decline')}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

/**
 * Next to the button: what they buy, for how much, for how long, and how they
 * can still go back on it.
 */
function Recap({ offer }: { offer: OfferView }) {
  const t = useTranslations('Offer');
  const {
    package: sold,
    price_cents,
    vat_rate,
    currency,
    installments,
    withdrawal_days,
  } = offer;
  const total = formatCents(withVat(price_cents, vat_rate), currency);
  const terms = [
    installments > 1 && t('installments', { count: installments }),
    sold.duration,
  ].filter(Boolean);
  return (
    <div className="border-border border-t pt-5 leading-relaxed">
      <p className="font-semibold">{t('recap', { name: sold.name, total })}</p>
      {terms.length > 0 && (
        <p className="text-muted-foreground">{terms.join(' · ')}</p>
      )}
      {withdrawal_days > 0 && (
        <p className="mt-4">
          {t('withdrawal.before', { days: withdrawal_days })}
        </p>
      )}
    </div>
  );
}
