'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { RequestError, sendJson } from '@/lib/sales/request';

/** Sends a change. What goes wrong is said by `onProblem`. */
export function useSave(
  onProblem: (text: string) => void = (text) => void toast.error(text)
) {
  const t = useTranslations('Sales');
  const [isSaving, setIsSaving] = useState(false);

  /** What the server answers, or null when it did not go through. */
  async function save<Reply = unknown>(
    ...request: Parameters<typeof sendJson>
  ): Promise<Reply | null> {
    setIsSaving(true);
    try {
      return await sendJson<Reply>(...request);
    } catch (err) {
      onProblem(err instanceof RequestError ? err.message : t('failed'));
      return null;
    } finally {
      setIsSaving(false);
    }
  }

  return { isSaving, save };
}
