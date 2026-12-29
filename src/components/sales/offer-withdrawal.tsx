'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { longDay } from '@/lib/sales/days';
import type { OfferView } from '@/lib/sales/offer-page';
import type { OfferReply } from './offer-page';

/**
 * To withdraw from what they have signed, for as long as they may: a button
 * that says so, and a second one that confirms it.
 */
export function OfferWithdrawal({
  offer,
  withdrawal,
  isPreview,
  post,
  onDone,
}: {
  offer: OfferView;
  withdrawal: NonNullable<OfferView['withdrawal']>;
  isPreview: boolean;
  post: (body: Record<string, unknown>) => Promise<OfferReply>;
  onDone: () => void;
}) {
  const t = useTranslations('Offer.withdrawal');
  const tOffer = useTranslations('Offer');
  const box = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [replyTo, setReplyTo] = useState(
    offer.buyer.email || offer.buyer.phone
  );
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState('');

  function show(open: boolean) {
    setIsOpen(open);
    setError('');
    // The button they pressed is gone, and the focus with it.
    requestAnimationFrame(() => box.current?.focus());
  }

  async function confirm() {
    setIsSending(true);
    setError('');
    try {
      const reply = await post({ action: 'cancel', reply_to: replyTo });
      if (!reply.error) return onDone();
      setError(reply.error);
    } catch {
      setError(tOffer('networkError'));
    } finally {
      setIsSending(false);
    }
  }

  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={t('button')}
      className="outline-none"
    >
      {isOpen ? (
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <blockquote className="border-foreground/30 border-l-2 pl-4">
            {withdrawal.statement}
          </blockquote>
          <div className="max-w-sm space-y-2">
            <Label htmlFor="reply-to" className="leading-snug">
              {t('replyTo')}
            </Label>
            <Input
              id="reply-to"
              name="reply_to"
              required
              maxLength={300}
              value={replyTo}
              onChange={(event) => setReplyTo(event.target.value)}
              className="bg-background h-11 px-3 md:text-base"
            />
          </div>
          {error && (
            <p role="alert" className="text-destructive font-medium">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              type="submit"
              className="h-11 px-5 text-base"
              disabled={isSending}
            >
              {isSending && <Loader2 className="animate-spin" />}
              {t('confirm')}
            </Button>
            <Button
              variant="outline"
              className="h-11 px-5 text-base"
              disabled={isSending}
              onClick={() => show(false)}
            >
              {t('back')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <p>{t('may', { day: longDay(withdrawal.until) })}</p>
          <Button
            variant="outline"
            className="h-auto min-h-11 px-4 py-2 text-base whitespace-normal"
            disabled={isPreview}
            onClick={() => show(true)}
          >
            {t('button')}
          </Button>
        </div>
      )}
    </div>
  );
}
