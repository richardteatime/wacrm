'use client';

import { useTranslations } from 'next-intl';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type { SavedTemplate } from '@/lib/ai/lead-agent/saved-template';
import {
  NoTemplates,
  TemplateDetails,
  TemplateSelect,
  useApprovedTemplates,
} from './lead-template';

/** What the lead agent sends to somebody who did not show up. */
export function LeadMissedCalls({
  template,
  onChange,
  disabled,
}: {
  /** Null to write only while it takes none. */
  template: SavedTemplate | null;
  onChange: (template: SavedTemplate | null) => void;
  disabled: boolean;
}) {
  const t = useTranslations('Settings.aiConfig.missedCalls');
  const templates = useApprovedTemplates();
  const field = { templates, disabled, onChange };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-muted-foreground text-xs">{t('templateDesc')}</p>
        {templates?.length === 0 && !template ? (
          <NoTemplates />
        ) : (
          <TemplateSelect value={template} none={t('none')} {...field} />
        )}
        {template && <TemplateDetails value={template} {...field} />}
      </CardContent>
    </Card>
  );
}
