import type { Notification } from '@/types';
import type { Translate } from '@/lib/i18n/translate';

/**
 * Where clicking a notification navigates, or null for no navigation.
 * `lead_received` opens the lead's contact, or the Lead Ads received-leads
 * view when the lead has no contact (e.g. email-only).
 */
export function notificationHref(
  notification: Pick<
    Notification,
    'type' | 'conversation_id' | 'contact_id' | 'client_id'
  >
): string | null {
  if (notification.type === 'lead_received') {
    return notification.contact_id
      ? `/contacts/${encodeURIComponent(notification.contact_id)}`
      : '/lead-ads';
  }
  if (notification.type === 'daily_limit_reached') {
    return '/settings?tab=sending';
  }
  if (notification.type === 'ai_stopped') return '/agents';
  if (notification.client_id) return `/clients/${notification.client_id}`;
  if (notification.type.startsWith('offer_') && notification.contact_id) {
    return `/contacts/${encodeURIComponent(notification.contact_id)}?tab=offers`;
  }
  if (notification.conversation_id) return `/inbox?c=${notification.conversation_id}`;
  // Somebody who booked a call without ever writing.
  return notification.contact_id
    ? `/contacts/${encodeURIComponent(notification.contact_id)}`
    : null;
}

const SALES_TITLE: Partial<Record<Notification['type'], string>> = {
  offer_viewed: 'offerViewedTitle',
  offer_signed: 'offerSignedTitle',
  offer_declined: 'offerDeclinedTitle',
  offer_cancelled: 'offerCancelledTitle',
  delivery_due: 'deliveryDueTitle',
  delivery_late: 'deliveryLateTitle',
  payment_late: 'paymentLateTitle',
};

/** Localize system notifications without rewriting stored text or personal names. */
export function notificationText(
  notification: Pick<Notification, 'type' | 'title' | 'body'>,
  names: { actor?: string | null; contact?: string | null },
  t: Translate
): { title: string; body: string | undefined } {
  if (notification.type === 'lead_received') {
    // The stored body is the lead's name and segment, kept as written.
    return { title: t('leadReceivedTitle'), body: notification.body };
  }
  if (notification.type === 'lead_qualified') {
    return { title: t('leadQualifiedTitle'), body: notification.body };
  }
  if (notification.type === 'lead_needs_human') {
    return { title: t('leadNeedsHumanTitle'), body: notification.body };
  }
  if (notification.type === 'lead_wrote_again') {
    return { title: t('leadWroteAgainTitle'), body: notification.body };
  }
  if (notification.type === 'ai_stopped') {
    return { title: t('aiStoppedTitle'), body: t('aiStoppedBody') };
  }
  if (notification.type === 'opted_out_wrote_again') {
    return { title: t('wroteAgainTitle'), body: notification.body };
  }
  if (notification.type === 'daily_limit_reached') {
    return { title: t('dailyLimitTitle'), body: t('dailyLimitBody') };
  }
  if (notification.type === 'appointment_booked') {
    return { title: t('appointmentBookedTitle'), body: notification.body };
  }
  if (notification.type === 'appointment_cancelled') {
    return { title: t('appointmentCancelledTitle'), body: notification.body };
  }
  const key = SALES_TITLE[notification.type];
  if (key) return { title: t(key), body: notification.body };
  if (notification.type !== 'conversation_assigned') {
    return { title: notification.title, body: notification.body };
  }
  return {
    title: t('assignedTitle'),
    body: t('assignedBody', {
      actor: names.actor || t('unknownActor'),
      contact: names.contact || t('unknownContact'),
    }),
  };
}
