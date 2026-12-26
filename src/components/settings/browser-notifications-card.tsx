'use client';

import { useState, useSyncExternalStore } from 'react';
import { Bell, BellOff, BellRing, CircleAlert, Loader2, ShieldCheck, Smartphone } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useBrowserNotifyPref } from '@/hooks/use-browser-notifications';
import {
  BROWSER_NOTIFY_CHANGE_EVENT,
  getNotificationPermission,
  writeBrowserNotifyPref,
  type BrowserNotifyPermission,
} from '@/lib/notifications/browser-notify';
import {
  usePushSubscription,
  type PushPlatform,
  type PushState,
} from '@/components/pwa/use-push-subscription';

// `Notification.permission` has no change event of its own. Re-read it
// whenever the tab regains focus (the user may have flipped the site
// setting in the browser UI) and whenever our own preference changes
// (right after requestPermission resolves).
function subscribePermission(onChange: () => void): () => void {
  window.addEventListener('focus', onChange);
  document.addEventListener('visibilitychange', onChange);
  window.addEventListener(BROWSER_NOTIFY_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('focus', onChange);
    document.removeEventListener('visibilitychange', onChange);
    window.removeEventListener(BROWSER_NOTIFY_CHANGE_EVENT, onChange);
  };
}

const serverPermission = (): BrowserNotifyPermission => 'unsupported';

export interface PushControlsProps {
  state: PushState;
  busy: boolean;
  platform: PushPlatform;
  onSubscribe: () => void;
  onUnsubscribe: () => void;
}

/**
 * Phone/app Web Push section: install guidance (iOS 16.4+ needs the app
 * on the Home Screen) and subscribe/unsubscribe for this device. The
 * permission prompt is only triggered by the button tap.
 */
export function PushControls({ state, busy, platform, onSubscribe, onUnsubscribe }: PushControlsProps) {
  const t = useTranslations('Settings.browserNotifications.push');
  const showInstall = !platform.isStandalone;

  let status: React.ReactNode = null;
  if (state === 'loading') {
    status = <p className="text-xs text-muted-foreground">{t('loading')}</p>;
  } else if (state === 'unsupported') {
    status = (
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>{platform.isIOS && !platform.isStandalone ? t('iosNeedsInstall') : t('unsupported')}</span>
      </p>
    );
  } else if (state === 'not_configured') {
    status = (
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>{t('notConfigured')}</span>
      </p>
    );
  } else if (state === 'denied') {
    status = (
      <p className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
        <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span>{t('denied')}</span>
      </p>
    );
  } else if (state === 'subscribed') {
    status = (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{t('statusSubscribed')}</p>
        <Button type="button" variant="outline" size="sm" onClick={onUnsubscribe} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <BellOff className="size-4" />}
          {t('disable')}
        </Button>
      </div>
    );
  } else {
    status = (
      <div className="space-y-2">
        <Button type="button" size="sm" onClick={onSubscribe} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <BellRing className="size-4" />}
          {t('enable')}
        </Button>
        <p className="text-xs text-muted-foreground">{t('permissionOnTap')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Smartphone className="size-4 text-muted-foreground" />
          {t('title')}
        </p>
        <p className="text-xs text-muted-foreground">{t('description')}</p>
      </div>
      {showInstall && (
        <p className="text-xs text-muted-foreground">
          {platform.isIOS ? t('iosInstall') : t('installHint')}
        </p>
      )}
      {status}
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
        <span>{t('privacy')}</span>
      </p>
    </div>
  );
}

function PushSection() {
  const t = useTranslations('Settings.browserNotifications.push');
  const { state, busy, platform, subscribe, unsubscribe } = usePushSubscription();

  const onSubscribe = async () => {
    const result = await subscribe();
    if (result === 'subscribed') toast.success(t('enabledToast'));
    else if (result === 'denied') toast.error(t('denied'));
    else if (result === 'error') toast.error(t('subscribeFailed'));
  };

  const onUnsubscribe = async () => {
    if (await unsubscribe()) toast.success(t('disabledToast'));
    else toast.error(t('unsubscribeFailed'));
  };

  return (
    <PushControls
      state={state}
      busy={busy}
      platform={platform}
      onSubscribe={() => void onSubscribe()}
      onUnsubscribe={() => void onUnsubscribe()}
    />
  );
}

/**
 * "Browser notifications" card — device-scoped opt-in for desktop
 * alerts about new customer messages (issue #516). Persistence is
 * localStorage; the browser's own permission grant is the real gate,
 * so the switch reads as off whenever that grant is missing.
 */
export function BrowserNotificationsCard({ className }: { className?: string }) {
  const t = useTranslations('Settings.browserNotifications');
  const enabled = useBrowserNotifyPref();
  const permission = useSyncExternalStore(
    subscribePermission,
    getNotificationPermission,
    serverPermission,
  );
  const [requesting, setRequesting] = useState(false);

  const supported = permission !== 'unsupported';
  const checked = enabled && permission === 'granted';

  const onToggle = async (next: boolean) => {
    if (!next) {
      writeBrowserNotifyPref(false);
      return;
    }
    if (permission === 'granted') {
      writeBrowserNotifyPref(true);
      return;
    }
    if (permission === 'denied') {
      toast.error(t('statusDenied'), { description: t('deniedHint') });
      return;
    }
    setRequesting(true);
    try {
      const result = await Notification.requestPermission();
      // Also dispatches the change event, which refreshes `permission`.
      writeBrowserNotifyPref(result === 'granted');
      if (result === 'denied') {
        toast.error(t('permissionDeniedToast'), { description: t('deniedHint') });
      }
    } finally {
      setRequesting(false);
    }
  };

  const sendTest = () => {
    try {
      new Notification(t('testTitle'), {
        body: t('testBody'),
        icon: '/icon',
        tag: 'wacrm-test-notification',
      });
    } catch {
      toast.error(t('unsupported'));
    }
  };

  const statusKey =
    permission === 'granted'
      ? 'statusGranted'
      : permission === 'denied'
        ? 'statusDenied'
        : 'statusDefault';

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Bell className="size-4 text-muted-foreground" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!supported ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CircleAlert className="size-4 shrink-0" />
            {t('unsupported')}
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {t('toggleLabel')}
                </p>
                <p className="text-xs text-muted-foreground">{t('toggleDesc')}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {requesting && (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                )}
                <Switch
                  checked={checked}
                  onCheckedChange={(next) => void onToggle(next)}
                  disabled={requesting || permission === 'denied'}
                  aria-label={t('toggleLabel')}
                />
              </div>
            </div>

            <p className="text-xs text-muted-foreground">{t(statusKey)}</p>

            {permission === 'denied' && (
              <p className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                <span>{t('deniedHint')}</span>
              </p>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={sendTest}
              disabled={!checked}
            >
              <BellRing className="size-4" />
              {t('sendTest')}
            </Button>
          </>
        )}
        <PushSection />
      </CardContent>
    </Card>
  );
}
