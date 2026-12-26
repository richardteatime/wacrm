'use client';

/**
 * Browser-side Web Push helpers: service worker registration, the
 * subscribe/unsubscribe flow, and the re-sync of an existing
 * subscription on app open. All server calls go to
 * /api/push/subscribe, which derives the account/user from the session.
 */

export const SERVICE_WORKER_URL = '/sw.js';
export const PUSH_API_URL = '/api/push/subscribe';

export type PushSubscribeResult = 'subscribed' | 'denied' | 'dismissed' | 'not_configured' | 'unsupported' | 'error';

/** Inlined at build time (Dockerfile build arg). Public by design. */
export function getVapidPublicKey(): string | null {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  return key ? key : null;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  // iPadOS 13+ reports itself as Mac; touch points tell them apart.
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
      scope: '/',
      updateViaCache: 'none',
    });
  } catch {
    return null;
  }
}

export async function getExistingSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function saveSubscription(subscription: PushSubscription): Promise<boolean> {
  const res = await fetch(PUSH_API_URL, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(subscription.toJSON()),
  });
  return res.ok;
}

async function deleteSubscription(endpoint: string): Promise<boolean> {
  const res = await fetch(PUSH_API_URL, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  });
  return res.ok;
}

/**
 * Must be called from a user tap: iOS only shows the permission prompt
 * for a user gesture, so permission is requested before any other await.
 */
export async function subscribeThisDevice(): Promise<PushSubscribeResult> {
  if (!isPushSupported()) return 'unsupported';
  const key = getVapidPublicKey();
  if (!key) return 'not_configured';

  const permission =
    Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (permission === 'denied') return 'denied';
  if (permission !== 'granted') return 'dismissed';

  try {
    await registerServiceWorker();
    const registration = await navigator.serviceWorker.ready;
    const subscription =
      (await registration.pushManager.getSubscription()) ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key),
      }));
    return (await saveSubscription(subscription)) ? 'subscribed' : 'error';
  } catch {
    return 'error';
  }
}

export async function unsubscribeThisDevice(): Promise<boolean> {
  try {
    const subscription = await getExistingSubscription();
    if (!subscription) return true;
    const { endpoint } = subscription;
    await subscription.unsubscribe();
    return await deleteSubscription(endpoint);
  } catch {
    return false;
  }
}

/**
 * On app open: register the worker and re-send an existing, permitted
 * subscription so the server copy is restored/refreshed (e.g. after the
 * push service rotated keys). Silent on failure — a signed-out visitor
 * just gets a 401.
 */
export async function syncExistingSubscription(): Promise<void> {
  if (!isPushSupported() || !getVapidPublicKey()) {
    await registerServiceWorker();
    return;
  }
  const registration = await registerServiceWorker();
  if (!registration || Notification.permission !== 'granted') return;
  try {
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await saveSubscription(subscription);
  } catch {
    // best effort
  }
}
