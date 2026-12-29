import { AiError, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS } from '../defaults'
import {
  incompleteResponse,
  isCutShort,
  mergeConsecutive,
  normalizeUsage,
  providerError,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
  type ProviderErrorBody,
} from './shared'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { isBlockedDestinationError, pinnedFetch } from '@/lib/webhooks/pinned-fetch'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const PRIVATE_HOST_ALLOWLIST_ENV = 'AI_PROVIDER_ALLOWED_PRIVATE_HOSTS'
const CHAT_PATH = '/chat/completions'

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function allowedPrivateHosts(): Set<string> {
  return new Set(
    (process.env[PRIVATE_HOST_ALLOWLIST_ENV] ?? '')
      .split(',')
      .map(normalizeHost)
      .filter(Boolean),
  )
}

function blockedUrlError(): AiError {
  return new AiError(t('ai.compatBlockedUrl', { envVar: PRIVATE_HOST_ALLOWLIST_ENV }), {
    code: 'blocked_url',
    status: 400,
  })
}

export function normalizeOpenAiCompatibleBaseUrl(baseUrl: string): string {
  const value = baseUrl.trim().replace(/\/+$/, '')
  if (!value) {
    throw new AiError(t('ai.compatBaseUrlRequired'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new AiError(t('ai.compatBaseUrlInvalid'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiError(t('ai.compatBaseUrlProtocol'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.protocol === 'http:' && !allowedPrivateHosts().has(normalizeHost(parsed.hostname))) {
    throw new AiError(t('ai.compatBaseUrlHttpsRequired', { envVar: PRIVATE_HOST_ALLOWLIST_ENV }), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.username || parsed.password) {
    throw new AiError(t('ai.compatBaseUrlCredentials'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  if (parsed.search || parsed.hash) {
    throw new AiError(t('ai.compatBaseUrlQuery'), {
      code: 'invalid_base_url',
      status: 400,
    })
  }

  const normalized = parsed.toString().replace(/\/+$/, '')
  return normalized.endsWith(CHAT_PATH) ? normalized : `${normalized}${CHAT_PATH}`
}

/** Another endpoint of the same provider, such as `/audio/transcriptions`. */
export function openAiCompatibleUrl(baseUrl: string, path: string): string {
  return normalizeOpenAiCompatibleBaseUrl(baseUrl).slice(0, -CHAT_PATH.length) + path
}

/**
 * POST to a server whose address an account typed in. Private addresses are
 * refused, unless the operator allows them.
 */
export async function postOpenAiCompatible(
  endpoint: string,
  init: {
    apiKey: string
    headers: Record<string, string>
    body: string | Uint8Array
    timeoutMs: number
  },
): Promise<Response> {
  let deliverable = false
  try {
    deliverable = await isDeliverableUrl(endpoint, {
      allowPrivateHosts: allowedPrivateHosts(),
    })
  } catch {
    deliverable = false
  }

  if (!deliverable) throw blockedUrlError()

  try {
    return await pinnedFetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...init.headers, Authorization: `Bearer ${init.apiKey}` },
      body: init.body,
      signal: AbortSignal.timeout(init.timeoutMs),
    }, { allowPrivateHosts: allowedPrivateHosts() })
  } catch (err) {
    if (isBlockedDestinationError(err)) throw blockedUrlError()
    throw toNetworkError(err)
  }
}

const NAME = 'OpenAI-compatible provider'

interface OpenAiCompatibleResponse {
  /** OpenRouter may find out that something is wrong after its 200. */
  error?: ProviderErrorBody
  choices?: {
    message?: { content?: string }
    finish_reason?: string
    error?: ProviderErrorBody
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

export async function generateOpenAiCompatible(
  args: ProviderArgs,
): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs, baseUrl, maxOutputTokens } = args
  const res = await postOpenAiCompatible(normalizeOpenAiCompatibleBaseUrl(baseUrl ?? ''), {
    apiKey,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: systemPrompt }, ...mergeConsecutive(messages)],
      max_tokens: maxOutputTokens ?? MAX_OUTPUT_TOKENS,
    }),
    timeoutMs,
  })

  if (!res.ok) throw await providerHttpError(NAME, res)

  const data = (await res.json().catch(() => null)) as OpenAiCompatibleResponse | null
  const choice = data?.choices?.[0]
  const error = data?.error ?? choice?.error
  if (error) throw providerError(NAME, Number(error.code) || 502, error)
  if (isCutShort(choice?.finish_reason)) throw incompleteResponse(NAME)
  const text = choice?.message?.content
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new AiError(t('ai.emptyResponse', { provider: NAME }), {
      code: 'empty_response',
    })
  }

  return {
    text,
    usage: normalizeUsage({
      prompt: data?.usage?.prompt_tokens,
      completion: data?.usage?.completion_tokens,
      total: data?.usage?.total_tokens,
    }),
  }
}
