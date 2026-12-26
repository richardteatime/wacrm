'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import {
  getExistingSubscription,
  getVapidPublicKey,
  isIOSDevice,
  isPushSupported,
  isStandaloneDisplay,
  subscribeThisDevice,
  unsubscribeThisDevice,
  type PushSubscribeResult,
} from './push-client';

export type PushState =
  | 'loading'
  | 'unsupported'
  | 'not_configured'
  | 'denied'
  | 'subscribed'
  | 'unsubscribed';

export interface PushPlatform {
  isIOS: boolean;
  isStandalone: boolean;
}

const noopSubscribe = () => () => {};
const serverFalse = () => false;

async function readPushState(): Promise<PushState> {
  if (!isPushSupported()) return 'unsupported';
  if (!getVapidPublicKey()) return 'not_configured';
  if (Notification.permission === 'denied') return 'denied';
  try {
    return (await getExistingSubscription()) ? 'subscribed' : 'unsubscribed';
  } catch {
    return 'unsubscribed';
  }
}

/** Push subscription state + actions for this device. */
export function usePushSubscription() {
  const [state, setState] = useState<PushState>('loading');
  const [busy, setBusy] = useState(false);
  const isIOS = useSyncExternalStore(noopSubscribe, isIOSDevice, serverFalse);
  const isStandalone = useSyncExternalStore(noopSubscribe, isStandaloneDisplay, serverFalse);

  useEffect(() => {
    let cancelled = false;
    void readPushState().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const subscribe = useCallback(async (): Promise<PushSubscribeResult> => {
    setBusy(true);
    try {
      const result = await subscribeThisDevice();
      setState(await readPushState());
      return result;
    } finally {
      setBusy(false);
    }
  }, []);

  const unsubscribe = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    try {
      const ok = await unsubscribeThisDevice();
      setState(await readPushState());
      return ok;
    } finally {
      setBusy(false);
    }
  }, []);

  const platform: PushPlatform = { isIOS, isStandalone };
  return { state, busy, platform, subscribe, unsubscribe };
}
