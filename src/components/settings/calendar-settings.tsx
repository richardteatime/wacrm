'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, Copy, Loader2, Webhook } from 'lucide-react';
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
import { useAuth } from '@/hooks/use-auth';
import { SettingsPanelHead } from './settings-panel-head';

/** What `/api/calendar` answers. */
interface Calendar {
  booking_url: string | null;
  webhook_path: string;
  webhook_secret: string | null;
  /** Only after saving. */
  free_times?: number;
}

export function CalendarSettings() {
  const { accountId, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Settings.calendar');
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  const [link, setLink] = useState('');
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId || !canEditSettings) return;
    let cancelled = false;
    fetch('/api/calendar')
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const loaded: Calendar = await res.json();
        if (cancelled) return;
        setCalendar(loaded);
        setLink(loaded.booking_url ?? '');
      })
      .catch(() => !cancelled && toast.error(t('loadFailed')));
    return () => {
      cancelled = true;
    };
  }, [accountId, canEditSettings, t]);

  const isDirty =
    calendar !== null && link.trim() !== (calendar.booking_url ?? '');

  async function handleSave() {
    setSaving(true);
    setProblem('');
    try {
      const res = await fetch('/api/calendar', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ booking_url: link }),
      });
      const body = await res.json();
      if (!res.ok) {
        setProblem(body.error ?? t('saveFailed'));
        return;
      }
      setCalendar(body);
      setLink(body.booking_url ?? '');
      toast.success(t(body.booking_url ? 'saveSuccess' : 'turnedOff'));
    } catch {
      setProblem(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="animate-in fade-in-50 max-w-2xl duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      {!canEditSettings && !profileLoading ? (
        <p className="text-muted-foreground text-sm">{t('adminOnlyHint')}</p>
      ) : (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-foreground flex items-center gap-2">
                <CalendarDays className="text-primary size-4" />
                {t('linkTitle')}
              </CardTitle>
              <CardDescription className="text-muted-foreground">
                {t('linkDesc')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="booking-url">{t('link')}</Label>
                <Input
                  id="booking-url"
                  inputMode="url"
                  autoComplete="off"
                  value={link}
                  onChange={(e) => {
                    setLink(e.target.value);
                    setProblem('');
                  }}
                  placeholder="https://cal.com/ada/intro"
                  disabled={calendar === null || saving}
                  aria-invalid={problem !== ''}
                  aria-describedby="booking-url-hint"
                />
                <p
                  id="booking-url-hint"
                  role={problem ? 'alert' : undefined}
                  className={
                    problem
                      ? 'text-destructive text-xs'
                      : 'text-muted-foreground text-xs'
                  }
                >
                  {problem ||
                    (calendar?.booking_url && calendar.free_times !== undefined
                      ? t('freeTimes', { count: calendar.free_times })
                      : t('linkHint'))}
                </p>
              </div>
              <Button onClick={handleSave} disabled={saving || !isDirty}>
                {saving && <Loader2 className="size-4 animate-spin" />}
                {t('save')}
              </Button>
            </CardContent>
          </Card>

          {calendar?.booking_url && calendar.webhook_secret && (
            <Card>
              <CardHeader>
                <CardTitle className="text-foreground flex items-center gap-2">
                  <Webhook className="text-primary size-4" />
                  {t('webhookTitle')}
                </CardTitle>
                <CardDescription className="text-muted-foreground">
                  {t('webhookDesc')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <CopyField
                  id="calendar-webhook-url"
                  label="Subscriber URL"
                  value={window.location.origin + calendar.webhook_path}
                />
                <CopyField
                  id="calendar-webhook-secret"
                  label="Secret"
                  type="password"
                  value={calendar.webhook_secret}
                />
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </section>
  );
}

/** Labels are Cal.com's own, to find them there. */
function CopyField({
  id,
  label,
  value,
  type = 'text',
}: {
  id: string;
  label: string;
  value: string;
  type?: 'text' | 'password';
}) {
  const t = useTranslations('Settings.calendar');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} type={type} readOnly value={value} />
        <Button
          variant="outline"
          size="icon"
          onClick={copy}
          aria-label={t('copy', { field: label })}
          title={t('copy', { field: label })}
        >
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );
}
