'use client';

import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useFormatter, useTranslations } from 'next-intl';
import { ClipboardList, Loader2 } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { createClient } from '@/lib/supabase/client';
import {
  LEAD_INTAKE_DISPLAY_SELECT,
  readableAnswer,
  toLeadIntakeDisplay,
  type LeadIntakeDisplay,
} from '@/lib/leads/intake-display';

// Meta lead form submissions for one contact (T4G, S17): every stored
// answer plus the submission attribution, newest first. Reads go through
// the browser client, so lead_intakes RLS still scopes the rows; the
// select never includes raw payload values (see intake-display.ts).

const MAX_INTAKES = 50;

/** Meta's own fields, under the names the rest of the card gives them. */
const CONTACT_FIELDS = new Map<string, 'name' | 'phone' | 'email'>([
  ['full_name', 'name'],
  ['phone_number', 'phone'],
  ['email', 'email'],
]);

export interface ContactLeadIntakesResult {
  intakes: LeadIntakeDisplay[];
  error: boolean;
}

export async function fetchContactLeadIntakes(
  supabase: SupabaseClient,
  contactId: string,
  accountId: string,
): Promise<ContactLeadIntakesResult> {
  const { data, error } = await supabase
    .from('lead_intakes')
    .select(LEAD_INTAKE_DISPLAY_SELECT)
    .eq('contact_id', contactId)
    .eq('account_id', accountId)
    .order('lead_created_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(MAX_INTAKES);

  if (error || !Array.isArray(data)) return { intakes: [], error: true };
  return {
    intakes: (data as unknown as Record<string, unknown>[]).map(toLeadIntakeDisplay),
    error: false,
  };
}

interface LeadIntakeAnswersListProps {
  intakes: LeadIntakeDisplay[];
  error: boolean;
}

export function LeadIntakeAnswersList({ intakes, error }: LeadIntakeAnswersListProps) {
  const t = useTranslations('Contacts.detailView.leadForm');
  const tContact = useTranslations('Contacts.detailView');
  const format = useFormatter();

  if (!error && intakes.length === 0) return null;

  return (
    <section className="space-y-2" aria-label={t('title')}>
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ClipboardList className="size-3.5" />
        {t('title')}
      </h3>
      {error && <p className="text-xs text-red-400">{t('error')}</p>}
      {intakes.map((intake) => {
        const submitted = new Date(intake.submittedAt);
        const attribution = [
          intake.campaign ? { label: t('campaign'), value: intake.campaign } : null,
          intake.adset ? { label: t('adset'), value: intake.adset } : null,
          intake.ad ? { label: t('ad'), value: intake.ad } : null,
          Number.isNaN(submitted.getTime())
            ? null
            : {
                label: t('submitted'),
                value: format.dateTime(submitted, { dateStyle: 'medium', timeStyle: 'short' }),
              },
        ].filter((row): row is { label: string; value: string } => row !== null);

        return (
          <div key={intake.id} className="rounded-lg border border-border/50 bg-muted/50 p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                {intake.formName && (
                  <p className="text-sm font-medium text-foreground break-words">{intake.formName}</p>
                )}
                {intake.formId && (
                  <p className="text-xs text-muted-foreground break-all">
                    {t('formId', { id: intake.formId })}
                  </p>
                )}
              </div>
              {intake.segment && (
                <Badge variant="secondary" className="shrink-0" title={t('segment')}>
                  {intake.segment}
                </Badge>
              )}
            </div>
            {attribution.length > 0 && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
                {attribution.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-muted-foreground">{row.label}</dt>
                    <dd className="text-foreground break-words">{row.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {intake.answers.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('noAnswers')}</p>
            ) : (
              <dl className="space-y-1.5 border-t border-border/50 pt-2">
                {intake.answers.map((answer) => {
                  const field = CONTACT_FIELDS.get(answer.key);
                  return (
                    <div key={answer.key}>
                      <dt className="text-xs text-muted-foreground break-words">
                        {field ? tContact(field) : readableAnswer(answer.label)}
                      </dt>
                      <dd className="text-sm text-foreground whitespace-pre-wrap break-words">
                        {readableAnswer(answer.value)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>
        );
      })}
    </section>
  );
}

interface ContactLeadAnswersProps {
  contactId: string;
  accountId: string | null | undefined;
}

/** Loads and shows the contact's lead form submissions. */
export function ContactLeadAnswers({ contactId, accountId }: ContactLeadAnswersProps) {
  const requestKey = accountId ? `${accountId}:${contactId}` : null;
  const [loaded, setLoaded] = useState<(ContactLeadIntakesResult & { key: string }) | null>(null);

  useEffect(() => {
    if (!requestKey || !accountId) return;
    let cancelled = false;
    fetchContactLeadIntakes(createClient(), contactId, accountId)
      .catch(() => ({ intakes: [], error: true }))
      .then((result) => {
        if (!cancelled) setLoaded({ ...result, key: requestKey });
      });
    return () => {
      cancelled = true;
    };
  }, [requestKey, contactId, accountId]);

  if (!requestKey) return null;
  if (!loaded || loaded.key !== requestKey) {
    return (
      <div className="flex justify-center py-2">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return <LeadIntakeAnswersList intakes={loaded.intakes} error={loaded.error} />;
}
