'use client';

import { useState } from 'react';
import { BellOff, Loader2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useCan } from '@/hooks/use-can';
import { isSilenced, mayBeAnswered, type OptOut } from '@/lib/whatsapp/opt-out';

// Who asked not to be written to, wherever a contact is shown.

interface OptOutProps {
  contact: OptOut & { id: string };
  /** Called with the mark as it is after a change. */
  onChange: (mark: OptOut) => void;
}

/** In the chat, where the composer would be. */
export function OptOutBanner({
  contact,
  lastInboundAt,
  onChange,
}: OptOutProps & { lastInboundAt?: string | null }) {
  const t = useTranslations('OptOut');
  if (!isSilenced(contact)) return null;
  const hasWrittenAgain = mayBeAnswered(contact, lastInboundAt);
  return (
    <div
      role="status"
      className="border-border bg-muted flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-3 text-xs sm:px-4"
    >
      {/* The basis sends the button to its own line in a narrow thread. */}
      <div className="flex min-w-0 flex-1 basis-56 gap-2">
        <BellOff className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0">
          <p className="text-foreground font-medium">{t('silenced')}</p>
          <p className="text-muted-foreground">
            {t(hasWrittenAgain ? 'wroteAgain' : 'nothingLeaves')}
          </p>
        </div>
      </div>
      <OptOutButton contact={contact} onChange={onChange} />
    </div>
  );
}

/** In the contact panels: the state, how we know, and the way to change it. */
export function OptOutStatus({ contact, onChange }: OptOutProps) {
  const t = useTranslations('OptOut');
  const format = useFormatter();
  const { opted_out_at: at, opted_out_via: via } = contact;
  return (
    <div className="space-y-2">
      {at && via && (
        <div className="flex gap-2 text-left">
          <BellOff className="text-muted-foreground mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="text-foreground text-sm">
              {t(isSilenced(contact) ? 'silenced' : 'noMarketing')}
            </p>
            <p className="text-muted-foreground text-xs">
              {t(`via.${via}`, {
                date: format.dateTime(new Date(at), {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              })}
            </p>
          </div>
        </div>
      )}
      <OptOutButton contact={contact} onChange={onChange} />
    </div>
  );
}

/** Set the mark by hand or take it back, after asking. */
function OptOutButton({ contact, onChange }: OptOutProps) {
  const t = useTranslations('OptOut');
  const canSend = useCan('send-messages');
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!canSend) return null;
  const action = isSilenced(contact) ? 'allow' : 'stop';

  async function apply() {
    setSaving(true);
    try {
      const res = await fetch(`/api/contacts/${contact.id}/opt-out`, {
        method: action === 'stop' ? 'POST' : 'DELETE',
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error ?? t('failed'));
        return;
      }
      setAsking(false);
      onChange(body);
      toast.success(t(`${action}.done`));
    } catch {
      toast.error(t('failed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
        {t(`${action}.button`)}
      </Button>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => !saving && setAsking(open)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`${action}.title`)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(`${action}.description`)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>
              {t('cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={apply} disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {t(`${action}.button`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
