import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
  type GenerateResult,
  type ProviderResult,
} from './types'
import { HANDOFF_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateOpenAiCompatible } from './providers/openai-compatible'
import { generateAnthropic } from './providers/anthropic'
import type { ProviderArgs } from './providers/shared'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
}

export interface GenerateStructuredArgs extends GenerateArgs {
  /** JSON Schema for the reply. A request, not a guarantee: validate. */
  schema: object
  maxOutputTokens: number
  effort?: ProviderArgs['effort']
}

/**
 * Generate a JSON reply from the account's configured provider and return
 * it raw. Throws `AiError` on any provider/network failure.
 */
export async function generateStructured(
  args: GenerateStructuredArgs,
): Promise<ProviderResult> {
  return callProvider(args)
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  const { messages } = args
  // Claude refuses a chat that ends with our own words, or carries on from
  // them: an automatic welcome, a draft when the team wrote last.
  const isOurs = messages.at(-1)?.role === 'assistant'
  const result = await callProvider({
    ...args,
    messages: isOurs ? [...messages, OUR_TURN] : messages,
  })
  return parseGeneration(result.text, result.usage)
}

const OUR_TURN: ChatMessage = {
  role: 'user',
  content: '(The customer has not written anything else since.)',
}

async function callProvider(
  args: GenerateArgs & Partial<GenerateStructuredArgs>,
): Promise<ProviderResult> {
  const { config, systemPrompt, messages, schema, maxOutputTokens, effort } = args
  const timeoutMs = aiRequestTimeoutMs()
  const providerArgs = {
    apiKey: config.apiKey,
    model: config.model,
    systemPrompt,
    messages,
    timeoutMs,
    baseUrl: config.baseUrl,
    schema,
    maxOutputTokens,
    effort,
  }

  switch (config.provider) {
    case 'openai':
      return generateOpenAi(providerArgs)
    case 'openai_compatible':
      return generateOpenAiCompatible(providerArgs)
    case 'anthropic':
      return generateAnthropic(providerArgs)
    default:
      throw new AiError(`Unsupported AI provider: ${config.provider}`, {
        code: 'unsupported_provider',
        status: 400,
      })
  }
}

/**
 * Split the raw model output into `{ text, handoff, usage }`. The
 * sentinel can appear alone or trailing a partial reply; either way we
 * treat the turn as a handoff and strip the marker from any remaining
 * text. `usage` is passed straight through (null when the provider
 * didn't report it).
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
): GenerateResult {
  const handoff = raw.includes(HANDOFF_SENTINEL)
  const text = raw.split(HANDOFF_SENTINEL).join('').trim()
  return { text, handoff, usage }
}
