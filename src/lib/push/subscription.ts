/**
 * Validation for browser PushSubscription JSON (`subscription.toJSON()`)
 * posted to /api/push/subscribe. Pure — shared by the API route and its
 * tests. Only the endpoint and the two encryption keys are accepted;
 * any other field (account/user ids included) is ignored.
 */

export const MAX_ENDPOINT_LENGTH = 2048
export const MAX_USER_AGENT_LENGTH = 512

// p256dh is a 65-byte uncompressed P-256 point (87 base64url chars),
// auth is a 16-byte secret (22 chars). Allow some slack for padding /
// alternative encodings without accepting arbitrary blobs.
const P256DH_RANGE = [80, 100] as const
const AUTH_RANGE = [16, 32] as const
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/

export interface PushSubscriptionInput {
  endpoint: string
  p256dh: string
  auth: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A push-service endpoint: absolute https URL, bounded length. */
export function parseEndpoint(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length === 0 || value.length > MAX_ENDPOINT_LENGTH) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !url.hostname) return null
  if (url.username || url.password) return null
  return value
}

function parseKey(value: unknown, [min, max]: readonly [number, number]): string | null {
  if (typeof value !== 'string') return null
  if (value.length < min || value.length > max) return null
  return BASE64URL.test(value) ? value : null
}

export function parsePushSubscription(body: unknown): PushSubscriptionInput | null {
  if (!isRecord(body)) return null
  const endpoint = parseEndpoint(body.endpoint)
  if (!endpoint || !isRecord(body.keys)) return null
  const p256dh = parseKey(body.keys.p256dh, P256DH_RANGE)
  const auth = parseKey(body.keys.auth, AUTH_RANGE)
  if (!p256dh || !auth) return null
  return { endpoint, p256dh, auth }
}

/** `{ endpoint }` body of the unsubscribe call. */
export function parseEndpointBody(body: unknown): string | null {
  return isRecord(body) ? parseEndpoint(body.endpoint) : null
}

export function normalizeUserAgent(value: string | null): string | null {
  if (!value) return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, MAX_USER_AGENT_LENGTH) : null
}
