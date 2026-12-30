import { useId, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check } from 'lucide-react';
import { longDay } from '@/lib/sales/days';
import { formatCents, vatOf, withVat } from '@/lib/sales/money';
import type { OfferView } from '@/lib/sales/offer-page';
import type { PackageContent } from '@/lib/sales/packages';
import { INSTALLMENT_DAYS, splitPrice } from '@/lib/sales/payments';
import { cn } from '@/lib/utils';

/** What it is about in the margin, the rest next to it. */
export function Section({
  label,
  id,
  className,
  children,
}: {
  label: string;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const labelId = useId();
  return (
    <section
      id={id}
      aria-labelledby={labelId}
      className={cn(
        'border-border grid scroll-mt-4 gap-x-10 gap-y-4 border-t py-9 sm:grid-cols-[10.5rem_minmax(0,1fr)]',
        className
      )}
    >
      <h2 id={labelId} className="font-semibold print:break-after-avoid">
        {label}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** What it costs, all of it, and when. `children` is what to do about it. */
export function OfferPrice({
  offer,
  children,
}: {
  offer: OfferView;
  children?: ReactNode;
}) {
  const t = useTranslations('Offer');
  const { price_cents, vat_rate, currency, installments } = offer;
  const money = (cents: number) => formatCents(cents, currency);
  return (
    <Section label={t('price')}>
      <dl className="space-y-2">
        {vat_rate > 0 && (
          <>
            <Row label={offer.package.name} value={money(price_cents)} />
            <Row
              label={t('vat', { rate: vat_rate })}
              value={money(vatOf(price_cents, vat_rate))}
            />
          </>
        )}
        <Row
          label={t('total')}
          value={money(withVat(price_cents, vat_rate))}
          isTotal={vat_rate > 0}
        />
      </dl>

      {installments > 1 ? (
        <div className="mt-8">
          <h3 className="font-medium">
            {t('installments', { count: installments })}
          </h3>
          <dl className="mt-3 space-y-2">
            {splitPrice(price_cents, installments).map((cents, i) => (
              <Row
                key={i}
                label={
                  i === 0
                    ? t('firstInstallment')
                    : t('laterInstallment', {
                        number: i + 1,
                        days: i * INSTALLMENT_DAYS,
                      })
                }
                value={money(withVat(cents, vat_rate))}
              />
            ))}
          </dl>
        </div>
      ) : (
        <p className="text-muted-foreground mt-3">{t('once')}</p>
      )}

      {children && (
        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
          {children}
          {/* Whoever has paid may still sign it after that day. */}
          {offer.status !== 'paid' && (
            <p className="text-muted-foreground text-sm">
              {t('validUntil', { day: longDay(offer.valid_until) })}
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

function Row({
  label,
  value,
  isTotal,
}: {
  label: string;
  value: string;
  isTotal?: boolean;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-6',
        isTotal && 'border-border border-t pt-3'
      )}
    >
      <dt className={cn(isTotal ? 'font-semibold' : 'text-muted-foreground')}>
        {label}
      </dt>
      <dd
        className={cn(
          'whitespace-nowrap tabular-nums',
          isTotal && 'text-2xl font-semibold tracking-tight'
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function OfferIncludes({
  sold: { includes, excludes },
}: {
  sold: PackageContent;
}) {
  const t = useTranslations('Offer');
  if (includes.length === 0 && !excludes) return null;
  return (
    <Section label={t('includes')}>
      <ul className="space-y-3">
        {includes.map((line, i) => (
          <li key={i} className="flex gap-3 leading-relaxed">
            <Check
              aria-hidden
              className="text-primary mt-1.5 size-4 shrink-0"
            />
            <span className="min-w-0">{line}</span>
          </li>
        ))}
      </ul>
      {excludes && (
        <p className="text-muted-foreground mt-5 leading-relaxed">
          {t('excludes', { list: excludes })}
        </p>
      )}
    </Section>
  );
}

/** The numbers of the package: days to deliver, days by their side, calls. */
export function OfferSteps({ sold }: { sold: PackageContent }) {
  const t = useTranslations('Offer');
  const { delivery, delivery_days, support_days, calls, accesses } = sold;
  const steps: { key: string; days: ReactNode; title: string; text: string }[] =
    [];
  if (delivery_days !== null) {
    steps.push({
      key: 'delivery',
      days: t('days', { count: delivery_days }),
      title: delivery || t('delivery'),
      text: accesses.length > 0 ? t('deliveryAccesses') : t('deliveryStart'),
    });
  }
  if (support_days !== null) {
    steps.push({
      key: 'support',
      days: t('days', { count: support_days }),
      title: t('support'),
      text: delivery_days !== null ? t('supportAfter') : t('supportStart'),
    });
  }
  if (calls.length > 0) {
    // The one that starts it all is counted apart from the others.
    const hasFirst = calls.some(({ anchor }) => anchor === 'start');
    const others = calls.length - (hasFirst ? 1 : 0);
    steps.push({
      key: 'calls',
      days: t('calls', { count: others || 1 }),
      title: t('callsTitle'),
      text: !hasFirst
        ? t('callsText')
        : others
          ? t('callsAndFirst')
          : t('callsOnlyFirst'),
    });
  }
  if (steps.length === 0) return null;
  return (
    <Section label={t('howItWorks')}>
      <ul className="space-y-7">
        {steps.map(({ key, days, title, text }) => (
          <li
            key={key}
            className="grid gap-x-6 gap-y-1 sm:grid-cols-[7.5rem_minmax(0,1fr)]"
          >
            <p className="text-2xl leading-tight font-semibold tracking-tight tabular-nums">
              {days}
            </p>
            <div>
              <p className="font-medium sm:pt-1">{title}</p>
              <p className="text-muted-foreground mt-1 leading-relaxed">
                {text}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function OfferCalls({ calls }: Pick<PackageContent, 'calls'>) {
  const t = useTranslations('Offer');
  if (calls.length === 0) return null;
  return (
    <Section label={t('callList')}>
      <ol className="gap-x-10 sm:columns-2">
        {calls.map(({ title }, i) => (
          <li key={i} className="flex break-inside-avoid gap-3 pb-2.5">
            <span className="text-muted-foreground w-5 shrink-0 text-right tabular-nums">
              {i + 1}
            </span>
            <span className="min-w-0">{title}</span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

export function OfferAccesses({ accesses }: Pick<PackageContent, 'accesses'>) {
  const t = useTranslations('Offer');
  if (accesses.length === 0) return null;
  return (
    <Section label={t('needed')}>
      <p className="text-muted-foreground leading-relaxed">{t('neededText')}</p>
      <ul className="mt-3 list-disc space-y-1.5 pl-5">
        {accesses.map((access) => (
          <li key={access}>{access}</li>
        ))}
      </ul>
    </Section>
  );
}
