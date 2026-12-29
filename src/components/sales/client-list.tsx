import type { ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import type { SalesAccount } from '@/lib/sales/account';
import { isOver } from '@/lib/sales/clients';
import { shortDay, type Day } from '@/lib/sales/days';
import { formatCents, withVat } from '@/lib/sales/money';
import {
  clientOverview,
  isOngoing,
  urgency,
  type ClientOverview,
} from '@/lib/sales/overview';
import type { ClientRow } from '@/lib/sales/queries';
import { refundDay } from '@/lib/sales/withdrawal';
import { cn } from '@/lib/utils';
import { StageBadge } from './badges';
import { useCallTime } from './use-call-time';

type Row = { client: ClientRow; overview: ClientOverview };

/** Those who need us, the most pressing first, then all the others. */
export function ClientList({
  clients,
  account,
}: {
  clients: ClientRow[];
  account: SalesAccount;
}) {
  const t = useTranslations('Sales.clients');
  const { today } = account;
  const rows = clients
    .map((client): Row => {
      return {
        client,
        overview: clientOverview(client, client.bookings, today),
      };
    })
    .sort((a, b) =>
      urgency(a.client, a.overview).localeCompare(urgency(b.client, b.overview))
    );
  const ongoing = rows.filter(({ overview }) => isOngoing(overview.stage));
  const others = rows.filter(({ overview }) => !isOngoing(overview.stage));

  if (rows.length === 0) {
    return (
      <Empty>
        {t('none')}{' '}
        <Link
          href="/clients?tab=offers"
          className="text-primary underline-offset-4 hover:underline"
        >
          {t('toOffers')}
        </Link>
      </Empty>
    );
  }
  return (
    <div className="space-y-8">
      {ongoing.length > 0 ? (
        <Rows rows={ongoing} account={account} label={t('ongoing')} />
      ) : (
        <Empty>{t('noneOngoing')}</Empty>
      )}
      {others.length > 0 && (
        <Rows rows={others} account={account} label={t('others')} />
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="border-border text-muted-foreground rounded-xl border border-dashed px-6 py-10 text-center text-sm">
      {children}
    </p>
  );
}

const COLUMNS =
  'lg:grid lg:grid-cols-[minmax(0,1.3fr)_7.5rem_minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1.1fr)] lg:gap-5';

function Rows({
  rows,
  account,
  label,
}: {
  rows: Row[];
  account: SalesAccount;
  label: string;
}) {
  const t = useTranslations('Sales.clients');
  return (
    <section aria-label={label}>
      <h2 className="text-foreground mb-3 text-sm font-semibold">
        {label}{' '}
        <span className="text-muted-foreground font-normal tabular-nums">
          {rows.length}
        </span>
      </h2>
      <div className="bg-card ring-foreground/10 overflow-hidden rounded-xl ring-1">
        <div
          aria-hidden
          className={cn(
            'border-border text-muted-foreground hidden border-b px-4 py-2.5 text-xs font-medium',
            COLUMNS
          )}
        >
          <span>{t('columns.client')}</span>
          <span>{t('columns.stage')}</span>
          <span>{t('columns.delivery')}</span>
          <span>{t('columns.call')}</span>
          <span>{t('columns.payments')}</span>
        </div>
        <ul className="divide-border divide-y">
          {rows.map((row) => (
            <ClientItem key={row.client.id} account={account} {...row} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function ClientItem({
  client,
  overview,
  account: { today, timeZone },
}: Row & { account: SalesAccount }) {
  const t = useTranslations('Sales.clients');
  const delivery = useDeliveryLine(client, overview);
  const call = useCallLine(client, overview, today);
  const money = useMoneyLine(client, overview, timeZone);
  return (
    <li>
      <Link
        href={`/clients/${client.id}`}
        className={cn(
          'hover:bg-muted/50 focus-visible:ring-ring/50 block space-y-3 px-4 py-3.5 text-sm outline-none focus-visible:ring-3 focus-visible:ring-inset lg:items-start lg:space-y-0',
          COLUMNS
        )}
      >
        <div className="flex items-start justify-between gap-3 lg:block">
          <div className="min-w-0">
            <p className="text-foreground truncate font-medium">
              {client.name}
            </p>
            <p className="text-muted-foreground truncate text-xs">
              {client.package.name}
            </p>
          </div>
          <span className="lg:hidden">
            <StageBadge stage={overview.stage} />
          </span>
        </div>
        <div className="hidden lg:block">
          <StageBadge stage={overview.stage} />
        </div>
        <Cell label={t('columns.delivery')} {...delivery} />
        <Cell label={t('columns.call')} {...call} />
        <Cell label={t('columns.payments')} {...money} />
      </Link>
    </li>
  );
}

interface Line {
  main: string;
  detail?: string;
  isLate?: boolean;
}

const NOTHING: Line = { main: '—' };

function Cell({ label, main, detail, isLate }: Line & { label: string }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 lg:block">
      <span className="text-muted-foreground text-xs leading-5 lg:sr-only">
        {label}
      </span>
      <div className="min-w-0">
        <p
          className={cn(
            'break-words tabular-nums',
            isLate ? 'text-status-critical font-medium' : 'text-foreground'
          )}
        >
          {main}
        </p>
        {detail && (
          <p className="text-muted-foreground text-xs break-words tabular-nums">
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}

function useDeliveryLine(client: ClientRow, overview: ClientOverview): Line {
  const t = useTranslations('Sales.clients');
  const { clock, support } = overview;
  if (isOver(client.status)) return NOTHING;
  switch (clock.state) {
    case 'running':
      return {
        main: t('daysLeft', { count: clock.left }),
        detail: t('by', { day: shortDay(clock.due) }),
      };
    case 'late':
      return {
        main: t('daysLate', { count: clock.late }),
        detail: t('wasDue', { day: shortDay(clock.due) }),
        isLate: true,
      };
    case 'waiting': {
      const waits = [
        clock.call && t('waitsCall'),
        clock.accesses.length > 0 &&
          t('waitsAccesses', { count: clock.accesses.length }),
      ];
      return {
        main: t('notStarted'),
        detail: waits.filter(Boolean).join(' · '),
      };
    }
  }
  if (support) {
    const day = shortDay(support.until);
    return support.left < 0
      ? { main: t('supportEnded'), detail: day }
      : {
          main: t('supportLeft', { count: support.left }),
          detail: t('until', { day }),
        };
  }
  if (clock.state === 'delivered') {
    return { main: t('delivered'), detail: shortDay(clock.on) };
  }
  return client.package.support_days === null
    ? NOTHING
    : { main: t('notStarted') };
}

function useCallLine(
  client: ClientRow,
  { next, calls }: ClientOverview,
  today: Day
): Line {
  const t = useTranslations('Sales.clients');
  const timeOf = useCallTime(today);
  if (next) {
    return { main: `${next.number}. ${next.title}`, detail: timeOf(next) };
  }
  return calls.length > 0 && !isOver(client.status)
    ? { main: t('allCalls') }
    : NOTHING;
}

function useMoneyLine(
  { offer, payments, status }: ClientRow,
  { money: { paid, total, next, late } }: ClientOverview,
  timeZone: string
): Line {
  const t = useTranslations('Sales.clients');
  const text = (cents: number) =>
    formatCents(withVat(cents, offer.vat_rate), offer.currency);
  if (status === 'refunded') return NOTHING;
  if (status === 'cancelled') {
    const cents = payments
      .filter(({ paid_on }) => paid_on)
      .reduce((sum, one) => sum + one.amount_cents, 0);
    return {
      main: t('paidSoFar', { amount: text(cents) }),
      detail: offer.cancelled_at
        ? t('refundBy', {
            day: shortDay(refundDay(offer.cancelled_at, timeZone)),
          })
        : undefined,
    };
  }
  if (!next) return { main: t('allPaid') };
  const amount = text(next.amount_cents);
  const day = shortDay(next.due_on);
  return late.length > 0
    ? {
        main: t('paymentLate', { amount }),
        detail: t('wasDue', { day }),
        isLate: true,
      }
    : { main: t('paidOf', { paid, total }), detail: `${amount} · ${day}` };
}
