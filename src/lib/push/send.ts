import type { SupabaseClient } from '@supabase/supabase-js'
import webpush from 'web-push'

import { supabaseAdmin } from '@/lib/automations/admin-client'
import { getT } from '@/lib/i18n/translate'
import { applyVapidDetails, readVapidConfig, type EnvLike, type VapidClient } from './vapid'

/**
 * Server-side Web Push delivery.
 *
 * Payloads are GENERIC by construction: callers pick a `kind`, never
 * free text, so no customer name/phone/answer can reach a push service
 * or a lock screen. The service worker (public/sw.js) shows the title
 * and body and opens the same-origin relative `url` on tap.
 *
 * Server-only: reads push_subscriptions with the service-role client.
 */

/** Per-request push-service timeout — a slow endpoint must not stall callers. */
export const PUSH_SEND_TIMEOUT_MS = 5_000
/** How long the push service may hold an undelivered alert (seconds). */
export const PUSH_TTL_SECONDS = 60 * 60

export type PushKind =
  | 'lead_received'
  | 'lead_qualified'
  | 'lead_needs_human'
  | 'lead_wrote_again'
  | 'opted_out_wrote_again'
  | 'ai_stopped'
  | 'daily_limit_reached'
  | 'appointment_booked'
  | 'appointment_cancelled'
  | 'offer_viewed'
  | 'offer_signed'
  | 'offer_declined'
  | 'offer_cancelled'
  | 'delivery_due'
  | 'delivery_late'
  | 'payment_late'

export interface PushPayload {
  title: string
  body: string
  /** Same-origin relative path opened on notification tap. */
  url: string
  /** Collapses repeated alerts of the same kind on the device. */
  tag: string
}

const KIND_COPY: Record<PushKind, { titleKey: string; bodyKey: string; url: string; tag: string }> = {
  lead_received: {
    titleKey: 'leadReceivedTitle',
    bodyKey: 'leadReceivedBody',
    url: '/notifications',
    tag: 'wacrm-lead-received',
  },
  lead_qualified: {
    titleKey: 'leadQualifiedTitle',
    bodyKey: 'leadQualifiedBody',
    url: '/notifications',
    tag: 'wacrm-lead-qualified',
  },
  lead_needs_human: {
    titleKey: 'leadNeedsHumanTitle',
    bodyKey: 'leadNeedsHumanBody',
    url: '/notifications',
    tag: 'wacrm-lead-needs-human',
  },
  lead_wrote_again: {
    titleKey: 'leadWroteAgainTitle',
    bodyKey: 'leadWroteAgainBody',
    url: '/notifications',
    tag: 'wacrm-lead-wrote-again',
  },
  ai_stopped: {
    titleKey: 'aiStoppedTitle',
    bodyKey: 'aiStoppedBody',
    url: '/notifications',
    tag: 'wacrm-ai-stopped',
  },
  opted_out_wrote_again: {
    titleKey: 'wroteAgainTitle',
    bodyKey: 'wroteAgainBody',
    url: '/notifications',
    tag: 'wacrm-opted-out-wrote-again',
  },
  daily_limit_reached: {
    titleKey: 'dailyLimitTitle',
    bodyKey: 'dailyLimitBody',
    url: '/notifications',
    tag: 'wacrm-daily-limit',
  },
  appointment_booked: {
    titleKey: 'appointmentBookedTitle',
    bodyKey: 'appointmentBookedBody',
    url: '/notifications',
    tag: 'wacrm-appointment-booked',
  },
  appointment_cancelled: {
    titleKey: 'appointmentCancelledTitle',
    bodyKey: 'appointmentCancelledBody',
    url: '/notifications',
    tag: 'wacrm-appointment-cancelled',
  },
  offer_viewed: {
    titleKey: 'offerViewedTitle',
    bodyKey: 'offerViewedBody',
    url: '/notifications',
    tag: 'wacrm-offer-viewed',
  },
  offer_signed: {
    titleKey: 'offerSignedTitle',
    bodyKey: 'offerSignedBody',
    url: '/notifications',
    tag: 'wacrm-offer-signed',
  },
  offer_declined: {
    titleKey: 'offerDeclinedTitle',
    bodyKey: 'offerDeclinedBody',
    url: '/notifications',
    tag: 'wacrm-offer-declined',
  },
  offer_cancelled: {
    titleKey: 'offerCancelledTitle',
    bodyKey: 'offerCancelledBody',
    url: '/notifications',
    tag: 'wacrm-offer-cancelled',
  },
  delivery_due: {
    titleKey: 'deliveryDueTitle',
    bodyKey: 'deliveryDueBody',
    url: '/notifications',
    tag: 'wacrm-delivery-due',
  },
  delivery_late: {
    titleKey: 'deliveryLateTitle',
    bodyKey: 'deliveryLateBody',
    url: '/notifications',
    tag: 'wacrm-delivery-late',
  },
  payment_late: {
    titleKey: 'paymentLateTitle',
    bodyKey: 'paymentLateBody',
    url: '/notifications',
    tag: 'wacrm-payment-late',
  },
}

export function buildPushPayload(kind: PushKind): PushPayload {
  const t = getT('Push')
  const copy = KIND_COPY[kind]
  return { title: t(copy.titleKey), body: t(copy.bodyKey), url: copy.url, tag: copy.tag }
}

/** Minimal surface of the `web-push` module used here (injectable for tests). */
export interface PushClient extends VapidClient {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { TTL: number; timeout: number; urgency: 'high' },
  ): Promise<unknown>
}

export interface SendPushInput {
  accountId: string
  userIds: string[]
  kind: PushKind
}

export interface SendPushDeps {
  db?: SupabaseClient
  client?: PushClient
  env?: EnvLike
}

export type SendPushResult =
  | { status: 'skipped'; reason: 'not_configured' | 'no_recipients' }
  | { status: 'error' }
  | { status: 'sent'; attempted: number; delivered: number; removed: number; failed: number }

interface SubscriptionRow {
  id: string
  endpoint: string
  p256dh: string
  auth: string
}

function statusCodeOf(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const code = (err as { statusCode: unknown }).statusCode
    return typeof code === 'number' ? code : null
  }
  return null
}

/**
 * Push a generic alert to every subscription of `userIds` inside
 * `accountId`. Never throws: returns a summary. Subscriptions the push
 * service reports as gone (404/410) are deleted; successful ones get
 * `last_success_at` stamped.
 */
export async function sendPushToUsers(input: SendPushInput, deps: SendPushDeps = {}): Promise<SendPushResult> {
  const config = readVapidConfig(deps.env ?? process.env)
  if (!config) return { status: 'skipped', reason: 'not_configured' }

  const userIds = [...new Set(input.userIds.filter(Boolean))]
  if (!input.accountId || userIds.length === 0) return { status: 'skipped', reason: 'no_recipients' }

  const client: PushClient = deps.client ?? (webpush as unknown as PushClient)
  const db = deps.db ?? supabaseAdmin()

  const { data, error } = await db
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('account_id', input.accountId)
    .in('user_id', userIds)
  if (error) {
    console.error('[push] failed to load subscriptions:', error.message)
    return { status: 'error' }
  }
  const rows = (data ?? []) as SubscriptionRow[]
  if (rows.length === 0) return { status: 'sent', attempted: 0, delivered: 0, removed: 0, failed: 0 }

  applyVapidDetails(client, config)
  const body = JSON.stringify(buildPushPayload(input.kind))

  const outcomes = await Promise.all(
    rows.map(async (row): Promise<'delivered' | 'removed' | 'failed'> => {
      try {
        await client.sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          body,
          { TTL: PUSH_TTL_SECONDS, timeout: PUSH_SEND_TIMEOUT_MS, urgency: 'high' },
        )
      } catch (err) {
        const code = statusCodeOf(err)
        if (code === 404 || code === 410) {
          const { error: delError } = await db.from('push_subscriptions').delete().eq('id', row.id)
          if (delError) console.error('[push] failed to delete expired subscription', row.id)
          return 'removed'
        }
        // Endpoint URLs are device capabilities — log the row id only.
        console.error('[push] delivery failed', { subscriptionId: row.id, statusCode: code })
        return 'failed'
      }
      await db
        .from('push_subscriptions')
        .update({ last_success_at: new Date().toISOString() })
        .eq('id', row.id)
      return 'delivered'
    }),
  )

  return {
    status: 'sent',
    attempted: rows.length,
    delivered: outcomes.filter((o) => o === 'delivered').length,
    removed: outcomes.filter((o) => o === 'removed').length,
    failed: outcomes.filter((o) => o === 'failed').length,
  }
}
