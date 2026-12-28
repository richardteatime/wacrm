'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TEMPLATE_TOKENS } from '@/lib/whatsapp/template-tokens';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';

/**
 * What a template says, and what goes in its variables when it is sent with
 * nobody there: fixed text, or a value looked up at that moment.
 */
export function TemplateVariables({
  body,
  values,
  onChange,
  disabled,
}: {
  /** The template's `body_text`. */
  body: string;
  /** By variable, as in `fillTemplateVariables`. */
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const t = useTranslations('TemplateVariables');
  const variables = extractTemplateVariables(body);
  return (
    <div className="space-y-3">
      <p className="border-border text-muted-foreground border-l-2 pl-3 text-xs break-words whitespace-pre-line">
        {body}
      </p>
      {variables.map((key) => {
        const value = values[key] ?? '';
        const set = (text: string) => onChange({ ...values, [key]: text });
        return (
          <div key={key} className="space-y-1.5">
            <Label htmlFor={`${id}-${key}`}>
              {t('label', { variable: `{{${key}}}` })}
            </Label>
            <Input
              id={`${id}-${key}`}
              value={value}
              onChange={(e) => set(e.target.value)}
              disabled={disabled}
              aria-describedby={`${id}-hint`}
            />
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_TOKENS.map((token) => (
                <Button
                  key={token}
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => set(`${value}{{ ${token} }}`)}
                >
                  {t(`tokens.${token}`)}
                </Button>
              ))}
            </div>
          </div>
        );
      })}
      {variables.length > 0 && (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {t('hint')}
        </p>
      )}
    </div>
  );
}
