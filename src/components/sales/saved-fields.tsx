'use client';

import { useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Field } from './field';

// Fields of the client's card. Each is saved by itself.

/** A day, saved as soon as it is picked. */
export function DayInput({
  value,
  onSave,
  ...props
}: {
  value: string;
  onSave: (day: string) => Promise<unknown>;
} & Omit<ComponentProps<typeof Input>, 'value' | 'type' | 'onChange'>) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      {...props}
      type="date"
      value={draft ?? value}
      onChange={async (event) => {
        const day = event.target.value;
        setDraft(day);
        // While the year is typed in, it goes through 0002 and 0020.
        if (day < '2000' || day === value) return;
        await onSave(day);
        setDraft(null);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

/** A text. Its button is there once it has changed. */
export function SavedText({
  label,
  hint,
  value,
  isLong = false,
  disabled,
  onSave,
  ...props
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  isLong?: boolean;
  disabled: boolean;
  /** Whether it went through. */
  onSave: (text: string) => Promise<boolean>;
} & Pick<ComponentProps<typeof Input>, 'inputMode' | 'placeholder'>) {
  const t = useTranslations('Sales');
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value;
  return (
    <form
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await onSave(text)) setDraft(null);
      }}
    >
      <Field label={label} hint={hint}>
        {(field) =>
          isLong ? (
            <Textarea
              {...field}
              rows={3}
              maxLength={5000}
              value={text}
              disabled={disabled && draft === null}
              onChange={(e) => setDraft(e.target.value)}
            />
          ) : (
            <Input
              {...field}
              {...props}
              value={text}
              disabled={disabled && draft === null}
              onChange={(e) => setDraft(e.target.value)}
            />
          )
        }
      </Field>
      {text !== value && (
        <Button type="submit" size="sm" disabled={disabled}>
          {t('save')}
        </Button>
      )}
    </form>
  );
}
