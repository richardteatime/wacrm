import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { getT } from '@/lib/i18n/translate'
import {
  normalizeUserAgent,
  parseEndpointBody,
  parsePushSubscription,
} from '@/lib/push/subscription'

const t = getT('Api')

// Web Push subscription registry for the signed-in user's devices.
//
// account_id / user_id always come from the session (getCurrentAccount),
// never from the body. Writes go through the service-role client because
// clients have no INSERT/UPDATE grant on push_subscriptions (077); every
// write is therefore scoped to ctx.userId here. Responses never echo the
// endpoint or keys.

function invalid() {
  return NextResponse.json({ error: t('push.invalidSubscription') }, { status: 400 })
}

function failed() {
  return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await getCurrentAccount()
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = await request.json().catch(() => null)
  const sub = parsePushSubscription(body)
  if (!sub) return invalid()

  const userAgent = normalizeUserAgent(request.headers.get('user-agent'))
  const db = supabaseAdmin()

  const { data: existing, error: loadError } = await db
    .from('push_subscriptions')
    .select('id, user_id')
    .eq('endpoint', sub.endpoint)
    .maybeSingle()
  if (loadError) {
    console.error('[push/subscribe] lookup failed:', loadError.message)
    return failed()
  }

  if (existing && existing.user_id !== ctx.userId) {
    // The endpoint belongs to another user (shared device or a forged
    // request) — never move it across users or tenants.
    return NextResponse.json({ error: t('push.endpointInUse') }, { status: 409 })
  }

  if (existing) {
    const { error } = await db
      .from('push_subscriptions')
      .update({
        account_id: ctx.accountId,
        p256dh: sub.p256dh,
        auth: sub.auth,
        user_agent: userAgent,
      })
      .eq('id', existing.id)
      .eq('user_id', ctx.userId)
    if (error) {
      console.error('[push/subscribe] update failed:', error.message)
      return failed()
    }
    return NextResponse.json({ ok: true })
  }

  const { error } = await db.from('push_subscriptions').insert({
    account_id: ctx.accountId,
    user_id: ctx.userId,
    endpoint: sub.endpoint,
    p256dh: sub.p256dh,
    auth: sub.auth,
    user_agent: userAgent,
  })
  if (error) {
    // Lost a race with a concurrent insert of the same endpoint.
    if (error.code === '23505') {
      return NextResponse.json({ error: t('push.endpointInUse') }, { status: 409 })
    }
    console.error('[push/subscribe] insert failed:', error.message)
    return failed()
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request) {
  let ctx
  try {
    ctx = await getCurrentAccount()
  } catch (err) {
    return toErrorResponse(err)
  }

  const body = await request.json().catch(() => null)
  const endpoint = parseEndpointBody(body)
  if (!endpoint) return invalid()

  const { error } = await supabaseAdmin()
    .from('push_subscriptions')
    .delete()
    .eq('endpoint', endpoint)
    .eq('user_id', ctx.userId)
  if (error) {
    console.error('[push/subscribe] delete failed:', error.message)
    return failed()
  }
  // Idempotent: unknown or foreign endpoints are a silent no-op.
  return NextResponse.json({ ok: true })
}
