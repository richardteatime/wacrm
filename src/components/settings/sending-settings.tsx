'use client';

import { useEffect, useState } from 'react';
import { BellOff, Clock, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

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
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { listTimeZones } from '@/lib/automations/time-of-day';
import { MAX_DAILY_CAP, parseDailyCap } from '@/lib/settings/daily-cap';
import { createClient } from '@/lib/supabase/client';
import {
  DEFAULT_SENDING_RULES,
  loadSendingRules,
  type SendingRules,
} from '@/lib/whatsapp/sending-rules';
import { SettingsPanelHead } from './settings-panel-head';

/** As in the database (migration 079). */
const MAX_REPLY_CHARS = 1000;

type Form = Record<'reply' | 'from' | 'to' | 'timeZone' | 'cap', string>;

const toForm = (rules: SendingRules): Form => ({
  reply: rules.optOutReply ?? '',
  from: rules.from,
  to: rules.to,
  timeZone: rules.timeZone,
  cap: String(rules.dailyTemplateCap ?? ''),
});

export function SendingSettings() {
  const { accountId, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Settings.sending');
  const [saved, setSaved] = useState<Form | null>(null);
  const [form, setForm] = useState(() => toForm(DEFAULT_SENDING_RULES));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    loadSendingRules(createClient(), accountId).then(
      (rules) => {
        if (cancelled) return;
        setSaved(toForm(rules));
        setForm(toForm(rules));
      },
      () => !cancelled && toast.error(t('loadFailed'))
    );
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const cap = parseDailyCap(form.cap);
  const isValid = cap !== undefined && form.from !== '' && form.to !== '';
  const isDirty =
    saved !== null && JSON.stringify(form) !== JSON.stringify(saved);
  const disabled = !canEditSettings || profileLoading || saved === null;

  async function handleSave() {
    if (!accountId || !isValid) return;
    setSaving(true);
    const { error } = await createClient()
      .from('accounts')
      .update({
        opt_out_reply: form.reply.trim() || null,
        send_from: form.from,
        send_to: form.to,
        time_zone: form.timeZone,
        daily_template_cap: cap,
      })
      .eq('id', accountId);
    setSaving(false);
    if (error) {
      toast.error(t('saveFailed'));
      return;
    }
    setSaved(form);
    toast.success(t('saveSuccess'));
  }

  return (
    <section className="animate-in fade-in-50 max-w-2xl duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      {!canEditSettings && !profileLoading && (
        <p className="text-muted-foreground mb-4 text-sm">
          {t('adminOnlyHint')}
        </p>
      )}
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground flex items-center gap-2">
              <BellOff className="text-primary size-4" />
              {t('stopTitle')}
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('stopDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Label htmlFor="opt-out-reply">{t('reply')}</Label>
            <Textarea
              id="opt-out-reply"
              value={form.reply}
              onChange={(e) => set({ reply: e.target.value })}
              placeholder={t('replyPlaceholder')}
              rows={2}
              maxLength={MAX_REPLY_CHARS}
              disabled={disabled}
              aria-describedby="opt-out-reply-hint"
            />
            <p
              id="opt-out-reply-hint"
              className="text-muted-foreground text-xs"
            >
              {t('replyHint')}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-foreground flex items-center gap-2">
              <Clock className="text-primary size-4" />
              {t('hoursTitle')}
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('hoursDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="grid gap-4 sm:grid-cols-[1fr_1fr_2fr]">
                <div className="space-y-2">
                  <Label htmlFor="send-from">{t('from')}</Label>
                  <Input
                    id="send-from"
                    type="time"
                    value={form.from}
                    onChange={(e) => set({ from: e.target.value })}
                    disabled={disabled}
                    aria-describedby="send-hours-hint"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="send-to">{t('to')}</Label>
                  <Input
                    id="send-to"
                    type="time"
                    value={form.to}
                    onChange={(e) => set({ to: e.target.value })}
                    disabled={disabled}
                    aria-describedby="send-hours-hint"
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="send-zone">{t('timeZone')}</Label>
                  <Select
                    value={form.timeZone}
                    onValueChange={(zone) => zone && set({ timeZone: zone })}
                    disabled={disabled}
                  >
                    <SelectTrigger id="send-zone" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {listTimeZones(form.timeZone).map((zone) => (
                        <SelectItem key={zone} value={zone}>
                          {zone}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p id="send-hours-hint" className="text-muted-foreground text-xs">
                {t(form.from === form.to ? 'allDay' : 'hoursHint')}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="daily-cap">{t('cap')}</Label>
              <Input
                id="daily-cap"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_DAILY_CAP}
                step={1}
                value={form.cap}
                onChange={(e) => set({ cap: e.target.value })}
                placeholder={t('capPlaceholder')}
                disabled={disabled}
                aria-invalid={cap === undefined}
                aria-describedby="daily-cap-hint"
                className="sm:max-w-40"
              />
              <p id="daily-cap-hint" className="text-muted-foreground text-xs">
                {cap === undefined
                  ? t('capInvalid', { max: MAX_DAILY_CAP })
                  : t('capHint')}
              </p>
            </div>
          </CardContent>
        </Card>

        {canEditSettings && (
          <Button
            onClick={handleSave}
            disabled={disabled || saving || !isDirty || !isValid}
          >
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t('save')}
          </Button>
        )}
      </div>
    </section>
  );
}
