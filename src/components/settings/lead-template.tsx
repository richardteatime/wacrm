'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { TemplateVariables } from '@/components/templates/template-variables';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAuth } from '@/hooks/use-auth';
import type { SavedTemplate } from '@/lib/ai/lead-agent/saved-template';
import { createClient } from '@/lib/supabase/client';

// Choosing the templates that the lead agent sends by itself.

export interface ApprovedTemplate {
  name: string;
  language: string;
  body_text: string;
}

/** All there is to choose from. Null until we know. */
export function useApprovedTemplates(): ApprovedTemplate[] | null {
  const { accountId } = useAuth();
  const t = useTranslations('Settings.aiConfig.templates');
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
  return templates;
}

interface TemplateFieldProps {
  /** With an empty name until one is chosen. */
  value: SavedTemplate;
  templates: ApprovedTemplate[] | null;
  disabled: boolean;
}

/** The same name can exist in several languages. */
const keyOf = (name: string, language: string) => `${name}::${language}`;

const chosen = ({ value, templates }: TemplateFieldProps) =>
  templates?.find(
    ({ name, language }) =>
      name === value.template && language === value.language
  );

const NONE = '__none__';

export function TemplateSelect({
  none,
  onChange,
  ...field
}: Omit<TemplateFieldProps, 'value'> & {
  value: SavedTemplate | null;
  /** What to call going without, where that is a choice. */
  none?: string;
  onChange: (value: SavedTemplate | null) => void;
}) {
  const id = useId();
  const t = useTranslations('Settings.aiConfig.templates');
  const { value, templates, disabled } = field;
  const current = value?.template && keyOf(value.template, value.language);
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{t('label')}</Label>
      <Select
        value={current || (none ? NONE : null)}
        onValueChange={(key) => {
          if (!key || key === NONE) return onChange(null);
          const [template, language] = key.split('::');
          onChange({ template, language, variables: {} });
        }}
        disabled={disabled}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={t('choose')} />
        </SelectTrigger>
        <SelectContent>
          {none && <SelectItem value={NONE}>{none}</SelectItem>}
          {templates?.map(({ name, language }) => (
            <SelectItem
              key={keyOf(name, language)}
              value={keyOf(name, language)}
            >
              {`${name} (${language})`}
            </SelectItem>
          ))}
          {current && !chosen({ ...field, value }) && (
            <SelectItem value={current}>
              {`${value.template} (${value.language})`}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

/** What the chosen one says and what goes in it, or why it cannot leave. */
export function TemplateDetails({
  onChange,
  ...field
}: TemplateFieldProps & {
  onChange: (value: SavedTemplate) => void;
}) {
  const t = useTranslations('Settings.aiConfig.templates');
  const { value, templates, disabled } = field;
  const template = chosen(field);
  if (template) {
    return (
      <TemplateVariables
        body={template.body_text}
        values={value.variables}
        onChange={(variables) => onChange({ ...value, variables })}
        disabled={disabled}
      />
    );
  }
  return templates && value.template ? (
    <p role="alert" className="text-destructive text-xs">
      {t('notApproved')}
    </p>
  ) : null;
}

export function NoTemplates() {
  const t = useTranslations('Settings.aiConfig.templates');
  return (
    <p className="text-muted-foreground text-sm">
      {t.rich('empty', {
        link: (chunks) => <SettingsLink tab="templates">{chunks}</SettingsLink>,
      })}
    </p>
  );
}

export function SettingsLink({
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
