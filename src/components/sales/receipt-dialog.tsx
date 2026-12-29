'use client';

import { useState } from 'react';
import { Copy, Loader2, Mail } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Offer } from '@/lib/sales/offers';
import { withdrawalReceipt } from '@/lib/sales/withdrawal';
import { Problem } from './field';
import { useSave } from './use-save';

/**
 * The receipt for whoever withdrew from the contract, where the chat could
 * not take it or they wanted it somewhere else: to be sent by hand.
 */
export function ReceiptDialog({
  offer,
  timeZone,
  onClose,
  onSent,
}: {
  offer: Pick<Offer, 'id' | 'number' | 'cancelled_at' | 'cancellation'>;
  timeZone: string;
  onClose: () => void;
  onSent: () => Promise<void>;
}) {
  const t = useTranslations('Sales.offers.receipt');
  const tSales = useTranslations('Sales');
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);

  const to = offer.cancellation!.reply_to;
  const subject = t('title', { number: offer.number });
  const text = withdrawalReceipt(offer, timeZone);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(tSales('offers.copyFailed'));
    }
  }

  async function confirm() {
    setProblem('');
    const isDone = await save('PATCH', `/api/offers/${offer.id}`, {
      action: 'receipt',
    });
    if (!isDone) return;
    toast.success(t('done'));
    onClose();
    await onSent();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug">{subject}</DialogTitle>
          <DialogDescription className="break-words">
            {t('description', { to })}
          </DialogDescription>
        </DialogHeader>
        <p className="border-border bg-muted max-h-72 overflow-y-auto rounded-lg border p-3 leading-relaxed whitespace-pre-line">
          {text}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={copy}>
            <Copy className="size-4" />
            {t('copy')}
          </Button>
          {to.includes('@') && (
            <a
              href={`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`}
              className={buttonVariants({ variant: 'outline' })}
            >
              <Mail className="size-4" />
              {t('mail')}
            </a>
          )}
        </div>
        <Problem>{problem}</Problem>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSaving}>
            {tSales('cancel')}
          </Button>
          <Button onClick={confirm} disabled={isSaving}>
            {isSaving && <Loader2 className="size-4 animate-spin" />}
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
