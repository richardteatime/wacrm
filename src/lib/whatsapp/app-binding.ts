import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { findSigningSecret, loadStoredLeadAdsConfigs } from '@/lib/meta-lead-ads/config'
import { decrypt } from './encryption'
import { checkAppSecretOwnsToken } from './meta-api'
import { verifyMetaWebhookSignature, type WebhookSigner } from './webhook-signature'

export interface AppBindingConfig {
  id: string
  account_id: string
  access_token: string
  app_secret_binding?: string | null
}

const REJECTION_TTL_MS = 10 * 60 * 1000
const rejectedUntil = new Map<string, number>()

export function forgetRejectedAppSecrets(): void {
  rejectedUntil.clear()
}

function bindingFor(appSecret: string, accessToken: string): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([appSecret, accessToken]))
    .digest('hex')
}

function wasRecentlyRejected(key: string): boolean {
  const until = rejectedUntil.get(key)
  if (until === undefined) return false
  if (until > Date.now()) return true
  rejectedUntil.delete(key)
  return false
}

async function rememberBinding(
  db: SupabaseClient,
  config: AppBindingConfig,
  binding: string,
): Promise<void> {
  const { error } = await db
    .from('whatsapp_config')
    .update({ app_secret_binding: binding })
    .eq('id', config.id)
    .eq('account_id', config.account_id)
  if (error) {
    console.error('[webhook] could not save the Meta app binding:', error.message)
  }
}

/**
 * The app that signed a delivery, or null when it is none of ours. Those in
 * the environment come first. An account whose leads already arrive has saved
 * the secret of its app in Lead Ads: that app can deliver its messages too,
 * and nobody else's. A failed lookup throws, so that Meta tries again.
 */
export async function findWebhookSigner(
  db: SupabaseClient,
  rawBody: string,
  signatureHeader: string | null,
): Promise<WebhookSigner | null> {
  const listed = verifyMetaWebhookSignature(rawBody, signatureHeader)
  if (listed || !signatureHeader) return listed

  const { configs } = await loadStoredLeadAdsConfigs(db)
  const secret = findSigningSecret(
    rawBody,
    signatureHeader,
    configs.map((config) => config.appSecret),
  )
  if (secret === null) return null
  const accountIds = configs
    .filter((config) => config.appSecret === secret)
    .map((config) => config.accountId)
  return { secret, hasOtherApps: true, accountIds }
}

export async function isSignedByAccountApp(
  db: SupabaseClient,
  config: AppBindingConfig,
  signer: WebhookSigner,
): Promise<boolean> {
  if (signer.accountIds) return signer.accountIds.includes(config.account_id)
  if (!signer.hasOtherApps) return true

  let accessToken: string
  try {
    accessToken = decrypt(config.access_token)
  } catch {
    console.error(
      `[webhook] delivery for account ${config.account_id} ignored: its access token cannot be decrypted, so the signing app cannot be checked`,
    )
    return false
  }

  const binding = bindingFor(signer.secret, accessToken)
  if (config.app_secret_binding === binding) return true

  const rejectionKey = `${config.id}:${binding}`
  if (wasRecentlyRejected(rejectionKey)) return false

  const ownership = await checkAppSecretOwnsToken({
    accessToken,
    appSecret: signer.secret,
  })

  if (ownership === 'owner') {
    await rememberBinding(db, config, binding)
    return true
  }
  if (ownership === 'not_owner') {
    rejectedUntil.set(rejectionKey, Date.now() + REJECTION_TTL_MS)
    console.error(
      `[webhook] delivery for account ${config.account_id} ignored: it was signed by a different Meta app than the one behind the account's access token`,
    )
    return false
  }
  console.error(
    `[webhook] delivery for account ${config.account_id} ignored: Meta could not confirm which app its access token belongs to`,
  )
  return false
}
