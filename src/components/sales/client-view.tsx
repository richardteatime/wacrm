'use client';

import { useCallback, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Copy,
  FileSignature,
  Loader2,
  MessageSquare,
  Send,
  User,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button, buttonVariants } from '@/components/ui/button';
import { zonedDayKey } from '@/lib/ai/usage-days';
import { isOver } from '@/lib/sales/clients';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useLoaded } from '@/hooks/use-loaded';
import { loadSalesAccount, type SalesAccount } from '@/lib/sales/account';
import { longDay } from '@/lib/sales/days';
import { offerPath } from '@/lib/sales/offers';
import { clientOverview, type ClientOverview } from '@/lib/sales/overview';
import { loadClient, type ClientRow } from '@/lib/sales/queries';
import { refundDay } from '@/lib/sales/withdrawal';
import { createClient } from '@/lib/supabase/client';
import { StageBadge } from './badges';
import { ClientCalls } from './client-calls';
import { ClientDelivery } from './client-delivery';
import { ClientDetails } from './client-details';
import { ClientPayments } from './client-payments';
import { ClientSupport } from './client-support';
import { ReceiptDialog } from './receipt-dialog';
import { useSave } from './use-save';

/** What each part of the card works with. */
export interface ClientCard {
  client: ClientRow;
  overview: ClientOverview;
  account: SalesAccount;
  /** Nothing can be changed: by them, or while something else is saved. */
  isLocked: boolean;
  /** Sends a change to /api/clients/:id + `path`. True when it is done. */
  change: (body: unknown, path?: string) => Promise<boolean>;
}

/** One client, from the first call to the last of their days with us. */
export function ClientView({ id }: { id: string }) {
  const t = useTranslations('Sales.client');
  const { accountId } = useAuth();
  const canEdit = useCan('send-messages');
  const { save } = useSave();
  const [isChanging, setIsChanging] = useState(false);

  const load = useCallback(async () => {
    const db = createClient();
    const [client, account] = await Promise.all([
      loadClient(db, id),
      loadSalesAccount(db, accountId!),
    ]);
    return { client, account };
  }, [accountId, id]);
  const { data, hasFailed, reload } = useLoaded(accountId ? load : null);

  if (!data) {
    return hasFailed ? (
      <Notice>{t('loadFailed')}</Notice>
    ) : (
      <Loader2 className="text-muted-foreground mx-auto my-16 size-6 animate-spin" />
    );
  }
  const { client, account } = data;
  if (!client) return <Notice>{t('gone')}</Notice>;

  const overview = clientOverview(client, client.bookings, account.today);
  const card: ClientCard = {
    client,
    overview,
    account,
    isLocked: isChanging || !canEdit,
    change: async (body, path = '') => {
      setIsChanging(true);
      const isDone = await save('PATCH', `/api/clients/${id}${path}`, body);
      // The next change starts from what this one has left.
      await reload();
      setIsChanging(false);
      return isDone !== null;
    },
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <ClientHeader {...card} reload={reload} />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <ClientDelivery {...card} />
          <ClientCalls {...card} />
        </div>
        <div className="min-w-0 space-y-4">
          <ClientSupport {...card} />
          <ClientPayments {...card} />
          <ClientDetails {...card} />
        </div>
      </div>
    </div>
  );
}

function BackLink() {
  const t = useTranslations('Sales.client');
  return (
    <Link
      href="/clients"
      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm"
    >
      <ArrowLeft className="size-4" />
      {t('back')}
    </Link>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-6">
      <BackLink />
      <p role="alert" className="text-foreground text-sm">
        {children}
      </p>
    </div>
  );
}

function ClientHeader({
  client,
  overview,
  account,
  isLocked,
  reload,
}: ClientCard & { reload: () => Promise<void> }) {
  const t = useTranslations('Sales.client');
  const { contact, offer } = client;
  const isRefundDue = client.status === 'cancelled';
  const link = buttonVariants({ variant: 'outline' });
  return (
    <header className="space-y-4">
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl font-bold tracking-tight">
            {client.name}
            <StageBadge stage={overview.stage} />
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {t('since', {
              name: client.package.name,
              day: longDay(client.started_on),
            })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {contact?.chat_id && (
            <Link href={`/inbox?c=${contact.chat_id}`} className={link}>
              <MessageSquare className="size-4" />
              {t('toChat')}
            </Link>
          )}
          {contact && (
            <Link href={`/contacts/${contact.id}`} className={link}>
              <User className="size-4" />
              {t('toContact')}
            </Link>
          )}
          <a
            href={offerPath(offer.token)}
            target="_blank"
            rel="noopener"
            className={link}
          >
            <FileSignature className="size-4" />
            {t('toOffer')}
          </a>
        </div>
      </div>
      {!offer.signed_at && !isOver(client.status) && (
        <Unsigned token={offer.token} />
      )}
      {offer.cancelled_at && (isRefundDue || !offer.receipt_sent_at) && (
        <Cancelled
          offer={offer}
          isRefundDue={isRefundDue}
          timeZone={account.timeZone}
          isLocked={isLocked}
          reload={reload}
        />
      )}
    </header>
  );
}

const NOTICE =
  'border-border bg-muted flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5 text-sm';

/** They have paid first: the link still lets them sign. */
function Unsigned({ token }: { token: string }) {
  const t = useTranslations('Sales.client');
  const tOffers = useTranslations('Sales.offers');
  async function copy() {
    try {
      await navigator.clipboard.writeText(
        window.location.origin + offerPath(token)
      );
      toast.success(tOffers('copied'));
    } catch {
      toast.error(tOffers('copyFailed'));
    }
  }
  return (
    <div className={NOTICE}>
      <p>{t('unsigned')}</p>
      <Button variant="outline" size="sm" onClick={copy}>
        <Copy className="size-3.5" />
        {tOffers('actions.copy')}
      </Button>
    </div>
  );
}

/** They have withdrawn from the contract: what is left for us to do. */
function Cancelled({
  offer,
  isRefundDue,
  timeZone,
  isLocked,
  reload,
}: {
  offer: ClientRow['offer'];
  isRefundDue: boolean;
  timeZone: string;
  isLocked: boolean;
  reload: () => Promise<void>;
}) {
  const t = useTranslations('Sales.client');
  const tOffers = useTranslations('Sales.offers');
  const [isSending, setIsSending] = useState(false);
  const at = offer.cancelled_at!;
  return (
    <div className={NOTICE}>
      <p className="max-w-prose min-w-0 leading-relaxed">
        {isRefundDue
          ? t('cancelled', {
              day: longDay(zonedDayKey(at, timeZone)),
              refund: longDay(refundDay(at, timeZone)),
            })
          : tOffers('story.cancelled', {
              day: longDay(zonedDayKey(at, timeZone)),
            })}
        {!offer.receipt_sent_at && ` ${tOffers('receiptDue')}`}
      </p>
      {!offer.receipt_sent_at && (
        <Button
          size="sm"
          disabled={isLocked}
          onClick={() => setIsSending(true)}
        >
          <Send className="size-3.5" />
          {tOffers('actions.receipt')}
        </Button>
      )}
      {isSending && (
        <ReceiptDialog
          offer={offer}
          timeZone={timeZone}
          onClose={() => setIsSending(false)}
          onSent={reload}
        />
      )}
    </div>
  );
}
