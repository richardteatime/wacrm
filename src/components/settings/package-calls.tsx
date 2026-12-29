'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Field } from '@/components/sales/field';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  CALL_ANCHORS,
  MAX_CALLS,
  type PlannedCall,
} from '@/lib/sales/packages';

/** The calls of a package, in order. One is open at a time. */
export function PackageCalls({
  calls,
  onChange,
}: {
  calls: PlannedCall[];
  onChange: (calls: PlannedCall[]) => void;
}) {
  const t = useTranslations('Settings.offers.calls');
  const [open, setOpen] = useState<number | null>(null);

  function add() {
    const last = calls.at(-1);
    onChange([
      ...calls,
      {
        title: '',
        anchor: last?.anchor ?? 'start',
        days: last ? last.days + 7 : 0,
        agenda: '',
        homework: '',
        bring: '',
      },
    ]);
    setOpen(calls.length);
  }

  function remove(index: number) {
    onChange(calls.filter((_, i) => i !== index));
    setOpen(null);
  }

  function move(index: number, to: number) {
    const moved = [...calls];
    moved.splice(to, 0, ...moved.splice(index, 1));
    onChange(moved);
    setOpen(to);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {calls.length > 0 && (
          <Accordion
            value={open === null ? [] : [open]}
            onValueChange={([next]) => setOpen(next ?? null)}
          >
            {calls.map((call, i) => (
              <AccordionItem key={i} value={i}>
                <AccordionTrigger className="min-h-11 items-center gap-3">
                  <span className="text-muted-foreground w-5 shrink-0 text-right tabular-nums">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block">{call.title || t('untitled')}</span>
                    <span className="text-muted-foreground block text-xs font-normal">
                      {t(`when.${call.anchor}`, { count: call.days || 0 })}
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent className="space-y-5 pt-2 pb-5">
                  <CallFields
                    call={call}
                    onChange={(patch) =>
                      onChange(
                        calls.map((other, j) =>
                          j === i ? { ...other, ...patch } : other
                        )
                      )
                    }
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => move(i, i - 1)}
                      disabled={i === 0}
                    >
                      <ArrowUp className="size-4" />
                      {t('up')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => move(i, i + 1)}
                      disabled={i === calls.length - 1}
                    >
                      <ArrowDown className="size-4" />
                      {t('down')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive ml-auto"
                      onClick={() => remove(i)}
                    >
                      <Trash2 className="size-4" />
                      {t('remove')}
                    </Button>
                  </div>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={add}
          disabled={calls.length >= MAX_CALLS}
        >
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </CardContent>
    </Card>
  );
}

function CallFields({
  call,
  onChange,
}: {
  call: PlannedCall;
  onChange: (patch: Partial<PlannedCall>) => void;
}) {
  const t = useTranslations('Settings.offers.calls');
  return (
    <>
      <Field label={t('callTitle')}>
        {(field) => (
          <Input
            {...field}
            maxLength={120}
            value={call.title}
            onChange={(e) => onChange({ title: e.target.value })}
          />
        )}
      </Field>
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4">
        <Field label={t('days')}>
          {(field) => (
            <Input
              {...field}
              type="number"
              min={0}
              max={730}
              value={Number.isNaN(call.days) ? '' : call.days}
              onChange={(e) => onChange({ days: e.target.valueAsNumber })}
            />
          )}
        </Field>
        <Field label={t('anchor')}>
          {({ id }) => (
            <Select
              value={call.anchor}
              onValueChange={(anchor) => anchor && onChange({ anchor })}
            >
              <SelectTrigger id={id} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CALL_ANCHORS.map((anchor) => (
                  <SelectItem key={anchor} value={anchor}>
                    {t(`anchors.${anchor}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      </div>
      {(['agenda', 'homework', 'bring'] as const).map((key) => (
        <Field key={key} label={t(key)}>
          {(field) => (
            <Textarea
              {...field}
              rows={2}
              maxLength={1000}
              value={call[key]}
              onChange={(e) => onChange({ [key]: e.target.value })}
            />
          )}
        </Field>
      ))}
    </>
  );
}
