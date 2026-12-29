'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Loader2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/sales/confirm-dialog';
import { Field, Problem } from '@/components/sales/field';
import { useSave } from '@/components/sales/use-save';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { Package, PackageContent } from '@/lib/sales/packages';
import { PackageCalls } from './package-calls';

/** As it is typed: numbers and lists are texts until it is saved. */
type Draft = Omit<
  PackageContent,
  'includes' | 'accesses' | 'delivery_days' | 'support_days'
> & {
  includes: string;
  accesses: string;
  delivery_days: string;
  support_days: string;
  price: string;
  is_active: boolean;
};

function toDraft(pack: Package | null): Draft {
  const { content } = pack ?? {};
  return {
    name: content?.name ?? '',
    audience: content?.audience ?? '',
    duration: content?.duration ?? '',
    includes: content?.includes.join('\n') ?? '',
    excludes: content?.excludes ?? '',
    delivery: content?.delivery ?? '',
    delivery_days: String(content?.delivery_days ?? ''),
    accesses: content?.accesses.join('\n') ?? '',
    support_days: String(content?.support_days ?? ''),
    calls: content?.calls ?? [],
    price: pack ? String(pack.price_cents / 100) : '',
    is_active: pack?.is_active ?? true,
  };
}

const toDays = (days: string) => (days.trim() ? Number(days) : null);

function fromDraft({ price, is_active, ...content }: Draft) {
  return {
    content: {
      ...content,
      includes: content.includes.split('\n'),
      accesses: content.accesses.split('\n'),
      delivery_days: toDays(content.delivery_days),
      support_days: toDays(content.support_days),
    },
    price_cents: price.trim() ? Math.round(Number(price) * 100) : null,
    is_active,
  };
}

/** One package, new when there is none to start from. */
export function PackageEditor({
  pack,
  currency,
  onDone,
}: {
  pack: Package | null;
  currency: string;
  onDone: (hasChanged: boolean) => void;
}) {
  const t = useTranslations('Settings.offers.package');
  const tSales = useTranslations('Sales');
  const [draft, setDraft] = useState(() => toDraft(pack));
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);
  const [isDeleting, setIsDeleting] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  // It takes the place of a list that may have been scrolled.
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'start' });
    top.current?.focus({ preventScroll: true });
  }, []);

  const set = (patch: Partial<Draft>) =>
    setDraft((before) => ({ ...before, ...patch }));

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setProblem('');
    const isDone = await save(
      pack ? 'PUT' : 'POST',
      pack ? `/api/packages/${pack.id}` : '/api/packages',
      fromDraft(draft)
    );
    if (!isDone) return;
    toast.success(tSales('saved'));
    onDone(true);
  }

  async function handleDelete() {
    const isDone = await save('DELETE', `/api/packages/${pack!.id}`);
    setIsDeleting(false);
    if (!isDone) return;
    toast.success(t('deleted'));
    onDone(true);
  }

  return (
    <div ref={top} tabIndex={-1} className="scroll-mt-4 outline-none">
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2.5"
        onClick={() => onDone(false)}
        disabled={isSaving}
      >
        <ArrowLeft className="size-4" />
        {t('back')}
      </Button>
      <h2 className="text-foreground mt-3 mb-5 text-lg font-semibold tracking-tight">
        {pack ? pack.content.name : t('new')}
      </h2>

      <form onSubmit={handleSave} className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('what')}</CardTitle>
            <CardDescription>{t('whatDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <Field label={t('name')}>
                {(field) => (
                  <Input
                    {...field}
                    required
                    maxLength={120}
                    value={draft.name}
                    onChange={(e) => set({ name: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('price', { currency })}>
                {(field) => (
                  <Input
                    {...field}
                    type="number"
                    inputMode="decimal"
                    required
                    min={0}
                    step="0.01"
                    value={draft.price}
                    onChange={(e) => set({ price: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label={t('audience')}>
              {(field) => (
                <Textarea
                  {...field}
                  rows={2}
                  maxLength={500}
                  value={draft.audience}
                  onChange={(e) => set({ audience: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('includes')} hint={t('includesHint')}>
              {(field) => (
                <Textarea
                  {...field}
                  rows={6}
                  value={draft.includes}
                  onChange={(e) => set({ includes: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('excludes')} hint={t('excludesHint')}>
              {(field) => (
                <Textarea
                  {...field}
                  rows={2}
                  maxLength={600}
                  value={draft.excludes}
                  onChange={(e) => set({ excludes: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('duration')} hint={t('durationHint')}>
              {(field) => (
                <Input
                  {...field}
                  maxLength={300}
                  value={draft.duration}
                  onChange={(e) => set({ duration: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('active')} hint={t('activeHint')}>
              {(field) => (
                <Switch
                  {...field}
                  className="flex"
                  checked={draft.is_active}
                  onCheckedChange={(is_active) => set({ is_active })}
                />
              )}
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('delivery')}</CardTitle>
            <CardDescription>{t('deliveryDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
              <Field label={t('deliveryName')} hint={t('deliveryNameHint')}>
                {(field) => (
                  <Input
                    {...field}
                    maxLength={60}
                    value={draft.delivery}
                    onChange={(e) => set({ delivery: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('deliveryDays')} hint={t('deliveryDaysHint')}>
                {(field) => (
                  <Input
                    {...field}
                    type="number"
                    min={1}
                    max={730}
                    value={draft.delivery_days}
                    onChange={(e) => set({ delivery_days: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label={t('accesses')} hint={t('accessesHint')}>
              {(field) => (
                <Textarea
                  {...field}
                  rows={3}
                  value={draft.accesses}
                  onChange={(e) => set({ accesses: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('supportDays')} hint={t('supportDaysHint')}>
              {(field) => (
                <Input
                  {...field}
                  type="number"
                  min={1}
                  max={730}
                  className="max-w-40"
                  value={draft.support_days}
                  onChange={(e) => set({ support_days: e.target.value })}
                />
              )}
            </Field>
          </CardContent>
        </Card>

        <PackageCalls
          calls={draft.calls}
          onChange={(calls) => set({ calls })}
        />

        <Problem>{problem}</Problem>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={isSaving}>
            {isSaving && <Loader2 className="size-4 animate-spin" />}
            {tSales('save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => onDone(false)}
            disabled={isSaving}
          >
            {tSales('cancel')}
          </Button>
          {pack && (
            <Button
              type="button"
              variant="destructive"
              className="ml-auto"
              onClick={() => setIsDeleting(true)}
              disabled={isSaving}
            >
              <Trash2 className="size-4" />
              {t('delete')}
            </Button>
          )}
        </div>
      </form>

      {isDeleting && (
        <ConfirmDialog
          title={t('deleteTitle', { name: pack!.content.name })}
          text={t('deleteText')}
          action={t('delete')}
          isDestructive
          isSaving={isSaving}
          onConfirm={handleDelete}
          onClose={() => setIsDeleting(false)}
        />
      )}
    </div>
  );
}
