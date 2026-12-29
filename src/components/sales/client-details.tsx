'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCan } from '@/hooks/use-can';
import { CLIENT_STATUSES, isOver } from '@/lib/sales/clients';
import type { ClientCard } from './client-view';
import { ConfirmDialog } from './confirm-dialog';
import { Field } from './field';
import { DayInput, SavedText } from './saved-fields';
import { useSave } from './use-save';

export function ClientDetails({
  client,
  account: { today },
  isLocked,
  change,
}: ClientCard) {
  const t = useTranslations('Sales.client.details');
  const isAdmin = useCan('edit-settings');
  const hasLaunch = client.package.calls.some(
    ({ anchor }) => anchor === 'launch'
  );
  // Whoever has withdrawn from the contract does not become active again.
  const statuses = client.offer.cancelled_at
    ? CLIENT_STATUSES.filter(isOver)
    : CLIENT_STATUSES;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <Field label={t('status')} hint={t('statusHint')}>
          {({ id }) => (
            <Select
              value={client.status}
              onValueChange={(status) => status && void change({ status })}
              disabled={isLocked}
            >
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statuses.map((status) => (
                  <SelectItem key={status} value={status}>
                    {t(`statuses.${status}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
        {hasLaunch && (
          <Field label={t('launch')} hint={t('launchHint')}>
            {(field) => (
              <div className="flex items-center gap-2">
                <DayInput
                  {...field}
                  className="w-44"
                  max={today}
                  value={client.launched_on ?? ''}
                  disabled={isLocked}
                  onSave={(launched_on) => change({ launched_on })}
                />
                {client.launched_on && (
                  <Button
                    variant="ghost"
                    disabled={isLocked}
                    onClick={() => change({ launched_on: null })}
                  >
                    {t('launchUndo')}
                  </Button>
                )}
              </div>
            )}
          </Field>
        )}
        <SavedText
          label={t('notes')}
          value={client.notes ?? ''}
          isLong
          disabled={isLocked}
          onSave={(notes) => change({ notes })}
        />
        {isAdmin && <Undo client={client} />}
      </CardContent>
    </Card>
  );
}

/** For whoever was marked as paid by mistake. */
function Undo({ client: { id, name, contact } }: Pick<ClientCard, 'client'>) {
  const t = useTranslations('Sales.client.undo');
  const router = useRouter();
  const [isAsking, setIsAsking] = useState(false);
  const { isSaving, save } = useSave();

  async function undo() {
    const isDone = await save('DELETE', `/api/clients/${id}`);
    if (!isDone) return setIsAsking(false);
    toast.success(t('done'));
    router.push(contact ? `/contacts/${contact.id}?tab=offers` : '/clients');
  }

  return (
    <>
      <Button variant="destructive" onClick={() => setIsAsking(true)}>
        {t('button')}
      </Button>
      {isAsking && (
        <ConfirmDialog
          title={t('title', { name })}
          text={t('text')}
          action={t('confirm')}
          isDestructive
          isSaving={isSaving}
          onConfirm={undo}
          onClose={() => setIsAsking(false)}
        />
      )}
    </>
  );
}
