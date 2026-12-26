/**
 * VAPID configuration for server-side Web Push.
 *
 *   VAPID_SUBJECT                 mailto: or https: contact (runtime)
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY  public key (build arg — also inlined
 *                                 into the client bundle for subscribe)
 *   VAPID_PRIVATE_KEY             private key (runtime secret only)
 *
 * When any of them is missing the push feature is "not configured":
 * senders skip cleanly and the settings UI says so. Never log values.
 */

export interface VapidConfig {
  subject: string
  publicKey: string
  privateKey: string
}

/** Environment lookup (defaults to process.env). */
export type EnvLike = Readonly<Record<string, string | undefined>>

/** Minimal surface of the `web-push` module the app uses. */
export interface VapidClient {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void
}

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export function readVapidConfig(env: EnvLike = process.env): VapidConfig | null {
  const subject = clean(env.VAPID_SUBJECT)
  const publicKey = clean(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY)
  const privateKey = clean(env.VAPID_PRIVATE_KEY)
  if (!subject || !publicKey || !privateKey) return null
  if (!/^(mailto:|https:\/\/)/i.test(subject)) return null
  return { subject, publicKey, privateKey }
}

/** Apply the config to a web-push client. */
export function applyVapidDetails(client: VapidClient, config: VapidConfig): void {
  client.setVapidDetails(config.subject, config.publicKey, config.privateKey)
}
