'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { TemplateVariables } from '@/components/templates/template-variables';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import {
  FOLLOW_UP_LIMITS,
  type FollowUpStep,
} from '@/lib/ai/lead-agent/follow-up-steps';
import { createClient } from '@/lib/supabase/client';

const FIRST_AFTER_HOURS = 48;
const NEXT_AFTER_HOURS = 24;

interface ApprovedTemplate {
  name: string;
  language: string;
  body_text: string;
}

/** The same name can exist in several languages. */
const keyOf = (name: string, language: string) => `${name}::${language}`;

/** What the lead agent writes to somebody who stopped answering. */
export function LeadFollowUps({
  steps,
  onChange,
  disabled,
}: {
  steps: FollowUpStep[];
  onChange: (steps: FollowUpStep[]) => void;
  disabled: boolean;
}) {
  const { accountId } = useAuth();
  const t = useTranslations('Settings.aiConfig.followUps');
  /** Null until we know. */
  const [templates, setTemplates] = useState<ApprovedTemplate[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from('message_templates')
      .select('name, language, body_text')
      .eq('account_id', accountId)
      .eq('status', 'APPROVED')
      .order('name')
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) toast.error(t('loadFailed'));
        else setTemplates(data);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  const add = () => {
    const last = steps.at(-1);
    onChange([
      ...steps,
      {
        hours: last ? last.hours + NEXT_AFTER_HOURS : FIRST_AFTER_HOURS,
        template: '',
        language: '',
        variables: {},
      },
    ]);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('title')}</CardTitle>
        <CardDescription>
          {t.rich('description', {
            link: (chunks) => (
              <SettingsLink tab="sending">{chunks}</SettingsLink>
            ),
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {steps.map((step, i) => (
          <Step
            key={i}
            n={i + 1}
            step={step}
            minHours={(steps[i - 1]?.hours || 0) + FOLLOW_UP_LIMITS.gapHours}
            templates={templates}
            disabled={disabled}
            onChange={(next) =>
              onChange(steps.map((other, j) => (j === i ? next : other)))
            }
            onRemove={() => onChange(steps.filter((_, j) => j !== i))}
          />
        ))}
        {templates?.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t.rich('noTemplates', {
              link: (chunks) => (
                <SettingsLink tab="templates">{chunks}</SettingsLink>
              ),
            })}
          </p>
        ) : (
          steps.length < FOLLOW_UP_LIMITS.max && (
            <Button
              variant="outline"
              onClick={add}
              disabled={disabled || !templates}
            >
              <Plus className="size-4" />
              {t('add')}
            </Button>
          )
        )}
      </CardContent>
    </Card>
  );
}

function Step({
  n,
  step,
  minHours,
  templates,
  disabled,
  onChange,
  onRemove,
}: {
  n: number;
  step: FollowUpStep;
  minHours: number;
  templates: ApprovedTemplate[] | null;
  disabled: boolean;
  onChange: (step: FollowUpStep) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const t = useTranslations('Settings.aiConfig.followUps');
  const current = step.template && keyOf(step.template, step.language);
  const template = templates?.find(
    ({ name, language }) => keyOf(name, language) === current
  );
  return (
    <fieldset className="border-border space-y-4 rounded-md border p-3">
      <legend className="sr-only">{t('step', { n })}</legend>
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
          <div className="space-y-2">
            <Label htmlFor={`${id}-hours`}>{t('hours')}</Label>
            <Input
              id={`${id}-hours`}
              type="number"
              inputMode="numeric"
              min={minHours}
              max={FOLLOW_UP_LIMITS.maxHours}
              value={Number.isNaN(step.hours) ? '' : step.hours}
              onChange={(e) =>
                onChange({ ...step, hours: e.target.valueAsNumber })
              }
              disabled={disabled}
              className="w-24"
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-template`}>{t('template')}</Label>
            <Select
              value={current || null}
              onValueChange={(key) => {
                const [name, language] = (key ?? '').split('::');
                onChange({
                  ...step,
                  template: name,
                  language,
                  variables: {},
                });
              }}
              disabled={disabled}
            >
              <SelectTrigger id={`${id}-template`} className="w-full">
                <SelectValue placeholder={t('choose')} />
              </SelectTrigger>
              <SelectContent>
                {templates?.map(({ name, language }) => (
                  <SelectItem
                    key={keyOf(name, language)}
                    value={keyOf(name, language)}
                  >
                    {`${name} (${language})`}
                  </SelectItem>
                ))}
                {current && !template && (
                  <SelectItem value={current}>
                    {`${step.template} (${step.language})`}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onRemove}
          disabled={disabled}
          aria-label={t('remove', { n })}
          title={t('remove', { n })}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      {template && (
        <TemplateVariables
          body={template.body_text}
          values={step.variables}
          onChange={(variables) => onChange({ ...step, variables })}
          disabled={disabled}
        />
      )}
      {templates && current && !template && (
        <p role="alert" className="text-destructive text-xs">
          {t('notApproved')}
        </p>
      )}
    </fieldset>
  );
}

function SettingsLink({
  tab,
  children,
}: {
  tab: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={`/settings?tab=${tab}`}
      className="text-primary underline-offset-4 hover:underline"
    >
      {children}
    </Link>
  );
}
