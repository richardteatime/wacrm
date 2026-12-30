import { AiError, type AiUsage, type ChatMessage } from '../types'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

// ============================================================
// Bits shared by the OpenAI + Anthropic adapters.
// ============================================================

export interface ProviderArgs {
  apiKey: string
  model: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
  /** Custom OpenAI-compatible base URL; omitted for native providers. */
  baseUrl?: string | null
  /** JSON Schema the reply must match. OpenAI and Anthropic enforce it;
   *  OpenAI-compatible servers differ too much to rely on it, so there the
   *  prompt has to ask for the format. Callers validate either way. */
  schema?: object
  /** Defaults to `MAX_OUTPUT_TOKENS`. */
  maxOutputTokens?: number
  /** How long to think before answering, where the model lets us say it.
   *  Defaults to what the provider thinks best. */
  effort?: 'low' | 'medium' | 'high'
}

/**
 * Coerce a provider's usage block into our normalized `AiUsage`, tolerant
 * of missing/partial fields (providers differ and older API versions may
 * omit counts). Returns null when there's nothing usable, so logging can
 * distinguish "no usage reported" from "zero tokens". `total` falls back
 * to prompt + completion when the provider doesn't send it (Anthropic).
 */
export function normalizeUsage(raw: {
  prompt?: unknown
  completion?: unknown
  total?: unknown
}): AiUsage | null {
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0
  const promptTokens = num(raw.prompt)
  const completionTokens = num(raw.completion)
  const total = num(raw.total)
  const totalTokens = total > 0 ? total : promptTokens + completionTokens
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) {
    return null
  }
  return { promptTokens, completionTokens, totalTokens }
}

/** Map a fetch rejection (timeout / DNS / offline) to a typed AiError. */
export function toNetworkError(err: unknown): AiError {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new AiError(t('ai.timeout'), {
      code: 'timeout',
      status: 504,
    })
  }
  const msg = err instanceof Error ? err.message : String(err)
  return new AiError(t('ai.unreachable', { message: msg }), {
    code: 'network_error',
    status: 502,
  })
}

/** Build a typed AiError from a non-2xx provider response, pulling the
 *  provider's own error message out of the JSON body when present. */
export async function providerHttpError(
  provider: string,
  res: Response,
): Promise<AiError> {
  let error: ProviderErrorBody = {}
  try {
    const body = (await res.json()) as { error?: ProviderErrorBody | string }
    error =
      typeof body?.error === 'string'
        ? { message: body.error }
        : (body?.error ?? {})
  } catch {
    // Non-JSON error body — fall back to the status line.
  }
  return providerError(provider, res.status, error)
}

/** What providers put under `error`, sometimes in a 200 as well. */
export interface ProviderErrorBody {
  message?: string
  code?: string | number
  type?: string
  metadata?: { limit_source?: string }
}

/** Each provider has its own way to say that the account cannot pay. */
const OUT_OF_CREDIT_RE =
  /insufficient_quota|billing|credit[ _]balance|spend_limit|key limit exceeded/i

function isOutOfCredit(status: number, error: ProviderErrorBody): boolean {
  if (status === 402) {
    // OpenRouter, while other answers it has set money aside for are written.
    return error.metadata?.limit_source !== 'openrouter_in_flight_budget'
  }
  return (
    [400, 403, 429].includes(status) &&
    OUT_OF_CREDIT_RE.test(`${error.code} ${error.type} ${error.message}`)
  )
}

export function providerError(
  provider: string,
  status: number,
  error: ProviderErrorBody,
): AiError {
  const detail = error.message ?? ''
  const code = isOutOfCredit(status, error)
    ? 'out_of_credit'
    : status === 401 || status === 403
      ? 'invalid_key'
      : status === 429
        ? 'rate_limited'
        : 'provider_error'
  const base =
    code === 'out_of_credit'
      ? t('ai.outOfCredit', { provider })
      : code === 'invalid_key'
        ? t('ai.invalidKey', { provider })
        : code === 'rate_limited'
          ? t('ai.rateLimited', { provider })
          : t('ai.apiError', { provider, status: String(status) })

  return new AiError(detail ? `${base}: ${detail}` : base, {
    code,
    // Surface an auth failure as 401 so the settings "Test key" button
    // can show "invalid key"; everything else is an upstream 502.
    status: code === 'invalid_key' ? 401 : 502,
  })
}

/** The reply is a piece of one, cut by the token limit or by a filter: as a
 *  message it would read as if it were whole. */
export function incompleteResponse(provider: string): AiError {
  return new AiError(t('ai.incompleteResponse', { provider }), {
    code: 'incomplete_response',
  })
}

/** What OpenAI and those who speak like it say when that happens. */
export function isCutShort(finishReason: string | undefined): boolean {
  return ['length', 'content_filter', 'error'].includes(finishReason ?? '')
}

/**
 * Collapse consecutive same-role turns into one (joined with blank
 * lines). Anthropic requires strictly alternating roles; merging is
 * also harmless for OpenAI and keeps the transcript compact.
 */
export function mergeConsecutive(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = `${last.content}\n\n${m.content}`
    } else {
      out.push({ role: m.role, content: m.content })
    }
  }
  return out
}
