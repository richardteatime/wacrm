'use client';

import { useRef, useState, type FormEvent } from 'react';
import { format } from 'date-fns';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { ContractText } from '@/components/sales/contract-text';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';
import {
  CONTRACT_FIELDS,
  missingFields,
  withBlanks,
  type ContractField,
} from '@/lib/sales/contract';
import { offerContract } from '@/lib/sales/offer-text';
import type { Package } from '@/lib/sales/packages';
import {
  SELLER_FIELDS,
  type SalesSettings,
  type SellerField,
} from '@/lib/sales/settings';

/** As it is typed: numbers are texts until it is saved. */
type Draft = Record<keyof Omit<SalesSettings, 'seller'>, string> & {
  seller: Record<SellerField, string>;
};

function toDraft(settings: SalesSettings): Draft {
  return {
    seller: Object.fromEntries(
      SELLER_FIELDS.map((field) => [field, settings.seller[field] ?? ''])
    ) as Draft['seller'],
    vat_rate: String(settings.vat_rate),
    offer_days: String(settings.offer_days),
    withdrawal_days: String(settings.withdrawal_days),
    payment_url: settings.payment_url ?? '',
    contract: settings.contract ?? '',
    clauses: settings.clauses ?? '',
  };
}

/** Left empty it is no number at all, rather than a 0. */
const toNumber = (text: string) => (text.trim() ? Number(text) : null);

/** The name it has among the fields of the contract. */
const contractField = (field: SellerField): ContractField =>
  field === 'privacy_url' || field === 'court' || field === 'place'
    ? field
    : `seller_${field}`;

const capitalize = (text: string) =>
  text.charAt(0).toLocaleUpperCase(APP_FORMAT_LOCALE) + text.slice(1);

export function ContractSettings({
  saved,
  sample,
  currency,
  onSaved,
}: {
  saved: SalesSettings;
  /** A package to try the contract with. */
  sample: Package | undefined;
  currency: string;
  onSaved: (settings: SalesSettings) => void;
}) {
  const t = useTranslations('Settings.offers');
  const tSales = useTranslations('Sales');
  const [draft, setDraft] = useState(() => toDraft(saved));
  const [problem, setProblem] = useState('');
  const { isSaving, save } = useSave(setProblem);

  const set = (patch: Partial<Draft>) =>
    setDraft((before) => ({ ...before, ...patch }));
  const isDirty = JSON.stringify(draft) !== JSON.stringify(toDraft(saved));

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setProblem('');
    const settings = await save<SalesSettings>('PUT', '/api/sales-settings', {
      ...draft,
      vat_rate: toNumber(draft.vat_rate),
      offer_days: toNumber(draft.offer_days),
      withdrawal_days: toNumber(draft.withdrawal_days),
    });
    if (!settings) return;
    toast.success(tSales('saved'));
    setDraft(toDraft(settings));
    onSaved(settings);
  }

  const today = format(new Date(), 'yyyy-MM-dd');
  const preview = offerContract(
    {
      number: `${today.slice(0, 4)}-001`,
      package: sample?.content ?? {
        name: '',
        audience: '',
        duration: '',
        includes: [],
        excludes: '',
        delivery: '',
        delivery_days: null,
        accesses: [],
        support_days: null,
        calls: [],
      },
      price_cents: sample?.price_cents ?? 0,
      vat_rate: Number(draft.vat_rate) || 0,
      currency,
      installments: 1,
    },
    { contract: draft.contract.trim() || null, seller: draft.seller },
    today
  );
  // What a package does not say is missing in that package, not here.
  const missing = missingFields(preview).filter((field) =>
    ['seller_contact', ...SELLER_FIELDS.map(contractField)].includes(field)
  );

  return (
    <form onSubmit={handleSave} className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('seller')}</CardTitle>
          <CardDescription>{t('sellerDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
          {SELLER_FIELDS.map((key) => (
            <Field
              key={key}
              label={capitalize(tSales(`fields.${contractField(key)}`))}
            >
              {(field) => (
                <Input
                  {...field}
                  maxLength={300}
                  value={draft.seller[key]}
                  onChange={(e) =>
                    set({ seller: { ...draft.seller, [key]: e.target.value } })
                  }
                />
              )}
            </Field>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('terms')}</CardTitle>
          <CardDescription>{t('termsDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
          <Field label={t('vat')} hint={t('vatHint')}>
            {(field) => (
              <Input
                {...field}
                type="number"
                inputMode="decimal"
                min={0}
                max={100}
                step="0.01"
                value={draft.vat_rate}
                onChange={(e) => set({ vat_rate: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('offerDays')} hint={t('offerDaysHint')}>
            {(field) => (
              <Input
                {...field}
                type="number"
                min={1}
                max={365}
                value={draft.offer_days}
                onChange={(e) => set({ offer_days: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('withdrawalDays')} hint={t('withdrawalDaysHint')}>
            {(field) => (
              <Input
                {...field}
                type="number"
                min={0}
                max={365}
                value={draft.withdrawal_days}
                onChange={(e) => set({ withdrawal_days: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('paymentUrl')} hint={t('paymentUrlHint')}>
            {(field) => (
              <Input
                {...field}
                inputMode="url"
                autoComplete="off"
                placeholder="https://"
                value={draft.payment_url}
                onChange={(e) => set({ payment_url: e.target.value })}
              />
            )}
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('contract')}</CardTitle>
          <CardDescription>{t('contractDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <ContractEditor
            text={draft.contract}
            onChange={(contract) => set({ contract })}
            preview={withBlanks(preview)}
            sampleName={sample?.content.name}
          />
          {missing.length > 0 && (
            <p className="border-border bg-muted rounded-lg border p-3">
              {t('missing', {
                fields: new Intl.ListFormat(APP_FORMAT_LOCALE).format(
                  missing.map((field) => tSales(`fields.${field}`))
                ),
              })}
            </p>
          )}
          <Field label={t('clauses')} hint={t('clausesHint')}>
            {(field) => (
              <Textarea
                {...field}
                rows={3}
                maxLength={2000}
                value={draft.clauses}
                disabled={!draft.contract.trim()}
                onChange={(e) => set({ clauses: e.target.value })}
              />
            )}
          </Field>
        </CardContent>
      </Card>

      <Problem>{problem}</Problem>
      <Button type="submit" disabled={isSaving || !isDirty}>
        {isSaving && <Loader2 className="size-4 animate-spin" />}
        {tSales('save')}
      </Button>
    </form>
  );
}

/** The text with its placeholders, or how it reads with a real package. */
function ContractEditor({
  text,
  onChange,
  preview,
  sampleName,
}: {
  text: string;
  onChange: (text: string) => void;
  preview: string;
  sampleName: string | undefined;
}) {
  const t = useTranslations('Settings.offers');
  const tSales = useTranslations('Sales');
  const area = useRef<HTMLTextAreaElement>(null);

  /** Where the cursor is, or in place of what is selected. */
  function insert(field: ContractField) {
    const { selectionStart = text.length, selectionEnd = text.length } =
      area.current ?? {};
    const placeholder = `{{${field}}}`;
    onChange(
      text.slice(0, selectionStart) + placeholder + text.slice(selectionEnd)
    );
    const cursor = selectionStart + placeholder.length;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(cursor, cursor);
    });
  }

  return (
    <Tabs defaultValue="text">
      <TabsList>
        <TabsTrigger value="text" className="px-3">
          {t('contractText')}
        </TabsTrigger>
        <TabsTrigger value="preview" className="px-3">
          {t('contractPreview')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="text" className="space-y-4 pt-2" keepMounted>
        <Field label={t('contractLabel')} hint={t('contractHint')}>
          {(field) => (
            <Textarea
              {...field}
              ref={area}
              rows={12}
              className="max-h-128 leading-relaxed"
              value={text}
              onChange={(e) => onChange(e.target.value)}
            />
          )}
        </Field>
        <details className="group">
          <summary className="text-foreground cursor-pointer font-medium">
            {t('placeholders')}
          </summary>
          <p className="text-muted-foreground mt-2 text-xs">
            {t('placeholdersHint')}
          </p>
          <ul className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {CONTRACT_FIELDS.map((field) => (
              <li key={field}>
                <button
                  type="button"
                  onClick={() => insert(field)}
                  className="hover:bg-muted focus-visible:ring-ring/50 w-full rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-3"
                >
                  <code className="text-foreground text-xs">{`{{${field}}}`}</code>
                  <span className="text-muted-foreground block text-xs">
                    {tSales(`fields.${field}`)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      </TabsContent>
      <TabsContent value="preview" className="space-y-3 pt-2">
        <p className="text-muted-foreground text-xs">
          {sampleName
            ? t('previewWith', { name: sampleName })
            : t('previewWithout')}
        </p>
        <div className="border-border max-h-128 overflow-y-auto rounded-lg border p-4">
          <ContractText text={preview} />
        </div>
      </TabsContent>
    </Tabs>
  );
}
