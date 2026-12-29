'use client';

import type { ReactNode, Ref } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, Check, Printer } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { longDay } from '@/lib/sales/days';
import { formatCents, withVat } from '@/lib/sales/money';
import type { OfferView } from '@/lib/sales/offer-page';
import { splitPrice } from '@/lib/sales/payments';
import { cn } from '@/lib/utils';
import type { OfferReply } from './offer-page';
import { OfferWithdrawal } from './offer-withdrawal';

/** Above the offer: what has become of it, and what comes next. */
export function OfferStatusPanel({
  offer,
  isPreview,
  post,
  onDone,
  ref,
}: {
  offer: OfferView;
  isPreview: boolean;
  post: (body: Record<string, unknown>) => Promise<OfferReply>;
  onDone: () => void;
  ref: Ref<HTMLDivElement>;
}) {
  const t = useTranslations('Offer');
  const { status, signed, withdrawal, cancelled, valid_until } = offer;

  if (cancelled) {
    return (
      <Panel ref={ref} title={t('cancelled.title')} isGood>
        <blockquote className="border-foreground/30 mt-5 border-l-2 pl-4">
          {cancelled.statement}
        </blockquote>
        <p>
          {t('cancelled.at', { at: cancelled.at })}{' '}
          {t('cancelled.next', { to: cancelled.reply_to })}
        </p>
        <PrintButton />
      </Panel>
    );
  }

  if (status === 'withdrawn') {
    return (
      <Panel ref={ref} title={t('withdrawnTitle')}>
        <p>{signed ? t('withdrawnSigned') : t('withdrawnText')}</p>
        {signed && <PrintButton />}
      </Panel>
    );
  }
  if (signed) {
    return (
      <Panel
        ref={ref}
        title={t('signedTitle')}
        isGood
        footer={
          withdrawal && (
            <OfferWithdrawal
              offer={offer}
              withdrawal={withdrawal}
              isPreview={isPreview}
              post={post}
              onDone={onDone}
            />
          )
        }
      >
        <p>
          {t('signedText', { name: signed.name, day: longDay(signed.day) })}
        </p>
        <Payment offer={offer} />
        <PrintButton />
      </Panel>
    );
  }
  if (status === 'paid') {
    return (
      <Panel ref={ref} title={t('paidTitle')} isGood>
        <p>{t('paidUnsigned')}</p>
      </Panel>
    );
  }
  if (status === 'expired') {
    return (
      <Panel ref={ref} title={t('expiredTitle', { day: longDay(valid_until) })}>
        <p>{t('expiredText')}</p>
      </Panel>
    );
  }
  if (status === 'declined') {
    return (
      <Panel ref={ref} title={t('declinedTitle')}>
        <p>{t('declinedText', { day: longDay(valid_until) })}</p>
      </Panel>
    );
  }
  return null;
}

function Panel({
  title,
  isGood,
  footer,
  ref,
  children,
}: {
  title: string;
  isGood?: boolean;
  /** What else they can do about it. Not for paper. */
  footer?: ReactNode;
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div className="border-border bg-card mt-10 rounded-xl border p-6 leading-relaxed sm:p-8">
      <div ref={ref} tabIndex={-1} role="status" className="outline-none">
        <h2 className="flex items-center gap-2.5 text-xl font-semibold tracking-tight">
          {isGood && (
            <Check aria-hidden className="text-status-good size-6 shrink-0" />
          )}
          {title}
        </h2>
        <div className="mt-2 space-y-5">{children}</div>
      </div>
      {footer && (
        <div className="border-border mt-6 border-t pt-6 print:hidden">
          {footer}
        </div>
      )}
    </div>
  );
}

function Payment({ offer }: { offer: OfferView }) {
  const t = useTranslations('Offer');
  const { status, signed, price_cents, vat_rate, currency, installments } =
    offer;
  if (status === 'paid') return <p>{t('paidText')}</p>;
  if (price_cents === 0) return null;
  if (!signed?.payment_url) return <p>{t('paymentByUs')}</p>;
  const [first] = splitPrice(price_cents, installments);
  const amount = formatCents(withVat(first, vat_rate), currency);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 print:hidden">
      <a
        href={signed.payment_url}
        target="_blank"
        rel="noreferrer"
        className={cn(buttonVariants(), 'h-12 px-6 text-base')}
      >
        {t('pay', { amount })}
        <ArrowUpRight aria-hidden />
      </a>
      <p className="text-muted-foreground">{t('payText')}</p>
    </div>
  );
}

function PrintButton() {
  const t = useTranslations('Offer');
  return (
    <Button
      variant="outline"
      className="h-11 px-4 text-base print:hidden"
      onClick={() => window.print()}
    >
      <Printer />
      {t('print')}
    </Button>
  );
}
