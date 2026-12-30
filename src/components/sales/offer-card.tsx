'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Copy,
  Ellipsis,
  ExternalLink,
  Pencil,
  ReceiptText,
  Send,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCan } from '@/hooks/use-can';
import { zonedDayKey } from '@/lib/ai/usage-days';
import { longDay } from '@/lib/sales/days';
import { priceText } from '@/lib/sales/offer-text';
import { offerPath, offerStatus, type OfferStatus } from '@/lib/sales/offers';
import type { ContactSales, OfferRow } from '@/lib/sales/queries';
import { refundDay } from '@/lib/sales/withdrawal';
import type { Contact } from '@/types';
import { OfferBadge } from './badges';
import { ConfirmDialog } from './confirm-dialog';
import { OfferDialog } from './offer-dialog';
import { PaidDialog } from './paid-dialog';
import { ReceiptDialog } from './receipt-dialog';
import { SendOfferDialog } from './send-offer-dialog';
import { useSave } from './use-save';

type Action =
  | 'send'
  | 'copy'
  | 'open'
  | 'edit'
  | 'paid'
  | 'withdraw'
  | 'receipt'
  | 'delete';

const ICON: Record<Action, LucideIcon> = {
  send: Send,
  copy: Copy,
  open: ExternalLink,
  edit: Pencil,
  paid: ReceiptText,
  withdraw: Undo2,
  receipt: Send,
  delete: Trash2,
};

/** What usually comes next, then what is there when needed. */
const ACTIONS: Record<OfferStatus, { next: Action[]; more: Action[] }> = {
  draft: { next: ['send', 'copy'], more: ['open', 'edit', 'delete'] },
  sent: { next: ['copy', 'paid'], more: ['open', 'edit', 'send', 'withdraw'] },
  viewed: {
    next: ['copy', 'paid'],
    more: ['open', 'edit', 'send', 'withdraw'],
  },
  declined: { next: ['edit'], more: ['open', 'withdraw'] },
  expired: { next: ['edit'], more: ['open', 'paid', 'withdraw'] },
  signed: { next: ['paid', 'send'], more: ['open', 'copy', 'withdraw'] },
  paid: { next: [], more: ['send', 'open', 'copy'] },
  withdrawn: { next: ['open'], more: [] },
  cancelled: { next: ['receipt', 'open'], more: ['copy'] },
};

/** Where it is our move, rather than theirs. */
const OURS: readonly OfferStatus[] = ['draft', 'signed'];

export function OfferCard({
  offer,
  contact,
  sales,
  onChange,
}: {
  offer: OfferRow;
  contact: Contact;
  sales: ContactSales;
  /** Also when something was refused: what is on the screen may be old. */
  onChange: (isClient: boolean) => Promise<void>;
}) {
  const t = useTranslations('Sales.offers');
  const canSend = useCan('send-messages');
  const [doing, setDoing] = useState<Action | null>(null);
  const { isSaving, save } = useSave();

  const { today, timeZone } = sales.account;
  const status = offerStatus(offer, today, offer.client);
  const { next, more } = ACTIONS[status];
  /** Whoever withdraws is owed a receipt of it. */
  const isReceiptDue = status === 'cancelled' && !offer.receipt_sent_at;
  const buttons = (canSend ? next : (['open'] as Action[])).filter(
    (action) => action !== 'receipt' || isReceiptDue
  );
  const isSigned = offer.signed_at !== null;
  const path = offerPath(offer.token);
  const link = window.location.origin + path;
  const close = () => setDoing(null);
  /** Once it is signed, what goes in the chat is their copy of it. */
  const label = (action: Action) =>
    action === 'send' && isSigned
      ? t('actions.sendCopy')
      : t(`actions.${action}`);

  /** The link first: browsers copy only right after a click. */
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      return void toast.error(t('copyFailed'));
    }
    if (status !== 'draft') return void toast.success(t('copied'));
    const isSent = await save('PATCH', `/api/offers/${offer.id}`, {
      action: 'sent',
    });
    if (isSent) toast.success(t('copiedDraft'));
    await onChange(false);
  }

  function run(action: Action) {
    if (action === 'copy') return void copy();
    if (action === 'open') return void window.open(path, '_blank', 'noopener');
    setDoing(action);
  }

  async function confirm(action: 'withdraw' | 'delete') {
    const isDone = await (action === 'delete'
      ? save('DELETE', `/api/offers/${offer.id}`)
      : save('PATCH', `/api/offers/${offer.id}`, { action, signed: isSigned }));
    close();
    if (isDone) toast.success(t(`${action}.done`));
    await onChange(false);
  }

  const dayOf = (at: string | null) =>
    at ? longDay(zonedDayKey(new Date(at), timeZone)) : '';
  const until = longDay(offer.valid_until);
  const story: Record<OfferStatus, string> = {
    draft: t('story.draft'),
    sent: t('story.sent', { day: dayOf(offer.sent_at), until }),
    viewed: t('story.viewed', { day: dayOf(offer.viewed_at), until }),
    declined: t('story.declined', { day: dayOf(offer.declined_at) }),
    expired: t('story.expired', { until }),
    signed: t('story.signed', { day: dayOf(offer.signed_at) }),
    paid: offer.signed_at
      ? t('story.paid', { day: dayOf(offer.signed_at) })
      : t('story.paidUnsigned'),
    withdrawn: offer.withdrawn_at
      ? t('story.withdrawn', { day: dayOf(offer.withdrawn_at) })
      : t('story.over'),
    cancelled: t('story.cancelled', { day: dayOf(offer.cancelled_at) }),
  };
  const refundBy = offer.cancelled_at
    ? refundDay(offer.cancelled_at, timeZone)
    : '';
  // Paid with the link, they may not be a client here yet.
  const isRefundDue =
    refundBy !== '' &&
    (offer.client ? offer.client.status === 'cancelled' : today <= refundBy);

  return (
    <li className="border-border bg-card rounded-lg border p-3 text-sm">
      <div className="flex items-start gap-2">
        <p className="text-foreground min-w-0 flex-1 font-medium">
          {offer.package.name}
        </p>
        <OfferBadge status={status} />
        {canSend && more.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="-my-1 -mr-1"
                  aria-label={t('more', { number: offer.number })}
                  disabled={isSaving}
                />
              }
            >
              <Ellipsis className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {more.map((action) => {
                const Icon = ICON[action];
                const isDestructive =
                  action === 'delete' || action === 'withdraw';
                return (
                  <DropdownMenuItem
                    key={action}
                    variant={isDestructive ? 'destructive' : 'default'}
                    onClick={() => run(action)}
                  >
                    <Icon className="size-4" />
                    {label(action)}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <p className="mt-0.5 tabular-nums">
        {priceText(offer)}
        {offer.installments > 1 &&
          ` · ${t('installments', { count: offer.installments })}`}
      </p>
      <p className="text-muted-foreground mt-2 text-xs leading-relaxed">
        {t('number', { number: offer.number })} {story[status]}
        {isRefundDue && ` ${t('refundBy', { day: longDay(refundBy) })}`}
        {isReceiptDue && ` ${t('receiptDue')}`}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {offer.client && (
          <Link
            href={`/clients/${offer.client.id}`}
            className={buttonVariants({
              size: 'sm',
              variant: isReceiptDue ? 'outline' : 'default',
            })}
          >
            {t('toClient')}
          </Link>
        )}
        {buttons.map((action, i) => {
          const Icon = ICON[action];
          const isOurs = OURS.includes(status) || isReceiptDue;
          return (
            <Button
              key={action}
              size="sm"
              variant={i === 0 && isOurs ? 'default' : 'outline'}
              onClick={() => run(action)}
              disabled={isSaving}
            >
              <Icon className="size-3.5" />
              {label(action)}
            </Button>
          );
        })}
      </div>

      {doing === 'edit' && (
        <OfferDialog
          contact={contact}
          sales={sales}
          offer={offer}
          onClose={close}
          onSaved={() => onChange(false)}
          onRefused={() => onChange(false)}
        />
      )}
      {doing === 'send' && (
        <SendOfferDialog
          offer={offer}
          contact={contact}
          link={link}
          lastInboundAt={sales.lastInboundAt}
          onCopy={copy}
          onClose={close}
          onSent={() => onChange(false)}
        />
      )}
      {doing === 'paid' && (
        <PaidDialog
          offer={offer}
          today={today}
          onClose={close}
          onPaid={() => onChange(true)}
          onRefused={() => onChange(false)}
        />
      )}
      {doing === 'receipt' && (
        <ReceiptDialog
          offer={offer}
          timeZone={timeZone}
          onClose={close}
          onSent={() => onChange(false)}
        />
      )}
      {(doing === 'withdraw' || doing === 'delete') && (
        <ConfirmDialog
          title={t(`${doing}.title`, { number: offer.number })}
          text={t(
            doing === 'withdraw' && isSigned
              ? 'withdraw.signedText'
              : `${doing}.text`
          )}
          action={t(`actions.${doing}`)}
          isDestructive
          isSaving={isSaving}
          onConfirm={() => confirm(doing)}
          onClose={close}
        />
      )}
    </li>
  );
}
