'use client';

import { useState } from 'react';
import { Copy, Loader2, Send } from 'lucide-react';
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
import { Textarea } from '@/components/ui/textarea';
import type { OfferRow } from '@/lib/sales/queries';
import { mayBeAnswered } from '@/lib/whatsapp/opt-out';
import { canWriteFreely } from '@/lib/whatsapp/sending-rules';
import type { Contact } from '@/types';
import { Field, Problem } from './field';
import { useSave } from './use-save';

/**
 * The link in the chat, with a few words, or why it cannot go there now. To
 * whoever has signed it is their copy, which has to be given to them.
 */
export function SendOfferDialog({
  offer,
  contact,
  link,
  lastInboundAt,
  onCopy,
  onClose,
  onSent,
}: {
  offer: OfferRow;
  contact: Contact;
  link: string;
  lastInboundAt: string | null;
  onCopy: () => Promise<void>;
  onClose: () => void;
  onSent: () => Promise<void>;
}) {
  const t = useTranslations('Sales.offers.send');
  const tSales = useTranslations('Sales');
  const isCopy = offer.signed_at !== null;
  const [text, setText] = useState(() => t(isCopy ? 'copyWords' : 'words'));
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);

  const refusal = !mayBeAnswered(contact, lastInboundAt)
    ? t('silenced')
    : !canWriteFreely(lastInboundAt)
      ? t('tooLate')
      : null;

  async function send() {
    setProblem('');
    // Marked first: the server says so if there is something missing in it.
    const isReady = await save('PATCH', `/api/offers/${offer.id}`, {
      action: 'sent',
    });
    if (!isReady) return;
    const isSent = await save('POST', '/api/whatsapp/send', {
      contact_id: contact.id,
      message_type: 'text',
      content_text: [text.trim(), link].filter(Boolean).join('\n\n'),
    });
    if (isSent) {
      toast.success(t(isCopy ? 'copyDone' : 'done'));
      onClose();
    }
    await onSent();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t(isCopy ? 'copyTitle' : 'title', { number: offer.number })}
          </DialogTitle>
          <DialogDescription>{refusal ?? t('description')}</DialogDescription>
        </DialogHeader>
        {!refusal && (
          <div className="space-y-3">
            <Field label={t('label')}>
              {(field) => (
                <Textarea
                  {...field}
                  rows={3}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
            </Field>
            <p className="text-muted-foreground text-xs break-all">{link}</p>
            <Problem>{problem}</Problem>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSaving}>
            {tSales('cancel')}
          </Button>
          {refusal ? (
            <Button
              onClick={() => {
                void onCopy();
                onClose();
              }}
            >
              <Copy className="size-4" />
              {tSales('offers.actions.copy')}
            </Button>
          ) : (
            <Button onClick={send} disabled={isSaving}>
              {isSaving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Send className="size-4" />
              )}
              {t('confirm')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
