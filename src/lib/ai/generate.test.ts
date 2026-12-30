import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/webhooks/pinned-fetch', () => ({
  pinnedFetch: (url: string, init: RequestInit) => globalThis.fetch(url, init),
  isBlockedDestinationError: () => false,
}))
import { generateReply, generateStructured, parseGeneration } from './generate'
import { AiError, type AiConfig, type ChatMessage } from './types'

function config(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    apiKey: 'sk-test',
    baseUrl: null,
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: false,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

function okResponse(json: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => json,
  } as unknown as Response
}

function errResponse(status: number, json: unknown): Response {
  return {
    ok: false,
    status,
    json: async () => json,
  } as unknown as Response
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

describe('parseGeneration', () => {
  it('returns text with no handoff', () => {
    expect(parseGeneration('Hello there')).toEqual({
      text: 'Hello there',
      handoff: false,
      usage: null,
    })
  })

  it('detects + strips the handoff sentinel', () => {
    expect(parseGeneration('[[HANDOFF]]')).toEqual({
      text: '',
      handoff: true,
      usage: null,
    })
    expect(parseGeneration('Let me get a human [[HANDOFF]]')).toEqual({
      text: 'Let me get a human',
      handoff: true,
      usage: null,
    })
  })

  it('passes usage straight through', () => {
    const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 }
    expect(parseGeneration('Hi', usage)).toEqual({
      text: 'Hi',
      handoff: false,
      usage,
    })
  })
})

describe('generateReply — OpenAI', () => {
  it('calls the chat completions endpoint and returns the reply', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        choices: [{ message: { content: 'Sure — happy to help!' } }],
        usage: { prompt_tokens: 42, completion_tokens: 8, total_tokens: 50 },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'openai' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(res).toEqual({
      text: 'Sure — happy to help!',
      handoff: false,
      usage: { promptTokens: 42, completionTokens: 8, totalTokens: 50 },
    })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toContain('api.openai.com')
    expect(opts.headers.Authorization).toBe('Bearer sk-test')
  })

  it('maps a 401 to an invalid_key AiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        errResponse(401, { error: { message: 'Incorrect API key' } }),
      ),
    )

    await expect(
      generateReply({
        config: config(),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_key', status: 401 })
  })

  it('throws on an empty completion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(okResponse({ choices: [{ message: { content: '' } }] })),
    )
    await expect(
      generateReply({
        config: config(),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toBeInstanceOf(AiError)
  })
})

describe('generateReply — Anthropic', () => {
  it('calls the messages endpoint with the version header and parses text blocks', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        content: [{ type: 'text', text: 'Hi there!' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 30, output_tokens: 6 },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await generateReply({
      config: config({ provider: 'anthropic', apiKey: 'sk-ant-x' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hello' }],
    })

    // Anthropic reports input/output only — total is summed by normalizeUsage.
    expect(res).toEqual({
      text: 'Hi there!',
      handoff: false,
      usage: { promptTokens: 30, completionTokens: 6, totalTokens: 36 },
    })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toContain('api.anthropic.com')
    expect(opts.headers['x-api-key']).toBe('sk-ant-x')
    expect(opts.headers['anthropic-version']).toBeTruthy()
  })

  it('detects handoff in the model output', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        okResponse({
          content: [{ type: 'text', text: '[[HANDOFF]]' }],
          stop_reason: 'end_turn',
        }),
      ),
    )
    const res = await generateReply({
      config: config({ provider: 'anthropic' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'I want to speak to a person' }],
    })
    expect(res.handoff).toBe(true)
    expect(res.text).toBe('')
  })

  it('drops a leading assistant turn so the payload starts on the customer', async () => {
    const sent = await messagesSent([
      { role: 'assistant', content: 'Welcome!' },
      { role: 'user', content: 'Hi' },
    ])
    expect(sent).toEqual([{ role: 'user', content: 'Hi' }])
  })

  // It refuses a chat that ends with our words, or goes on from them.
  it('is always asked something, even when the last word was ours', async () => {
    const sent = await messagesSent([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Welcome!' },
    ])
    expect(sent).toHaveLength(3)
    expect(sent.at(-1)).toMatchObject({ role: 'user' })
  })

  async function messagesSent(messages: ChatMessage[]): Promise<ChatMessage[]> {
    const fetchMock = vi.fn().mockResolvedValue(
      okResponse({
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await generateReply({
      config: config({ provider: 'anthropic' }),
      systemPrompt: 'sys',
      messages,
    })
    return JSON.parse(fetchMock.mock.calls[0][1].body).messages
  }
})

describe('generateReply — what no provider may get past us', () => {
  const reply = (provider: AiConfig['provider'], response: Response) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
    return generateReply({
      config: config({ provider, baseUrl: 'https://8.8.8.8/v1' }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
    })
  }
  const choice = (finish_reason: string) =>
    okResponse({ choices: [{ message: { content: 'So the price' }, finish_reason }] })
  const block = (stop_reason: string) =>
    okResponse({ content: [{ type: 'text', text: 'So the price' }], stop_reason })

  it.each([
    ['anthropic', block('max_tokens')],
    ['anthropic', block('refusal')],
    ['openai', choice('length')],
    ['openai', choice('content_filter')],
    ['openai_compatible', choice('length')],
    ['openai_compatible', choice('error')],
  ] as const)('a reply that %s cut short', async (provider, response) => {
    await expect(reply(provider, response)).rejects.toMatchObject({
      code: 'incomplete_response',
    })
  })

  it.each([
    ['openai', choice('stop')],
    // Some servers have words of their own for the end.
    ['openai_compatible', choice('eos')],
  ] as const)('but a whole one from %s is fine', async (provider, response) => {
    await expect(reply(provider, response)).resolves.toMatchObject({ text: 'So the price' })
  })

  it.each([
    [
      'anthropic',
      400,
      {
        type: 'invalid_request_error',
        message: 'Your credit balance is too low to access the Anthropic API.',
      },
    ],
    ['anthropic', 402, { type: 'billing_error', message: 'Payment required' }],
    ['openai', 429, { code: 'insufficient_quota', message: 'You exceeded your current quota' }],
    ['openai_compatible', 402, { code: 402, message: 'Insufficient credits' }],
    ['openai_compatible', 403, { code: 403, message: 'Key limit exceeded (total limit)' }],
  ] as const)('an account with %s that cannot pay (%i)', async (provider, status, error) => {
    await expect(reply(provider, errResponse(status, { error }))).rejects.toMatchObject({
      code: 'out_of_credit',
    })
  })

  it.each([
    [429, { message: 'Rate limit reached for requests' }, 'rate_limited'],
    [
      402,
      { message: 'Too many at once', metadata: { limit_source: 'openrouter_in_flight_budget' } },
      'provider_error',
    ],
    [500, { message: 'Overloaded' }, 'provider_error'],
  ])('and one that only has to wait is not one of those (%i)', async (status, error, code) => {
    await expect(
      reply('openai_compatible', errResponse(status, { error })),
    ).rejects.toMatchObject({ code })
  })

  it('an error that comes with a 200', async () => {
    const error = { code: 402, message: 'Insufficient credits' }
    await expect(reply('openai_compatible', okResponse({ error }))).rejects.toMatchObject({
      code: 'out_of_credit',
    })
    await expect(
      reply('openai_compatible', okResponse({ choices: [{ error: { message: 'gone' } }] })),
    ).rejects.toMatchObject({ code: 'provider_error' })
  })
})

describe('generateReply — OpenAI-compatible', () => {
  it('uses the configured endpoint and max_tokens', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Gateway reply' } }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await generateReply({
      config: config({
        provider: 'openai_compatible',
        model: 'llama-3.3-70b',
        baseUrl: 'https://8.8.8.8/v1/',
      }),
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'Hi' }],
    })

    expect(result).toEqual({
      text: 'Gateway reply',
      handoff: false,
      usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
    })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://8.8.8.8/v1/chat/completions')
    expect(opts.headers.Authorization).toBe('Bearer sk-test')
    expect(JSON.parse(opts.body).max_tokens).toBe(4096)
    expect(opts.redirect).toBe('manual')
  })

  it('blocks private hosts unless the operator explicitly allow-lists them', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    try {
      await expect(
        generateReply({
          config: config({
            provider: 'openai_compatible',
            baseUrl: 'https://127.0.0.1:11434/v1',
          }),
          systemPrompt: 'sys',
          messages: [{ role: 'user', content: 'Hi' }],
        }),
      ).rejects.toMatchObject({ code: 'blocked_url', status: 400 })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('allows an operator-approved private host', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Local reply' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const previous = process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
    process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = '127.0.0.1'
    try {
      const result = await generateReply({
        config: config({
          provider: 'openai_compatible',
          model: 'llama3.2',
          baseUrl: 'http://127.0.0.1:11434/v1',
        }),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      })
      expect(result.text).toBe('Local reply')
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      if (previous === undefined) delete process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS
      else process.env.AI_PROVIDER_ALLOWED_PRIVATE_HOSTS = previous
    }
  })

  it('does not follow redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 302 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      generateReply({
        config: config({
          provider: 'openai_compatible',
          baseUrl: 'https://8.8.8.8/v1',
        }),
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    ).rejects.toMatchObject({ code: 'provider_error' })

    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual')
  })
})

describe('generateStructured', () => {
  const schema = { type: 'object', properties: {} }
  const args = { systemPrompt: 'sys', messages: [{ role: 'user' as const, content: 'Hi' }], schema, maxOutputTokens: 4096 }

  async function call(provider: AiConfig['provider'], json: unknown, more: { model?: string; effort?: 'high' } = {}) {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(json))
    vi.stubGlobal('fetch', fetchMock)
    const result = await generateStructured({
      ...args,
      effort: more.effort,
      config: config({
        provider,
        baseUrl: provider === 'openai_compatible' ? 'https://8.8.8.8/v1' : null,
        ...(more.model && { model: more.model }),
      }),
    }).catch((err: unknown) => err)
    return { result, body: JSON.parse(fetchMock.mock.calls[0][1].body) }
  }

  it('has OpenAI enforce the schema and returns the text untouched', async () => {
    const { result, body } = await call('openai', {
      choices: [{ message: { content: '{"a":"[[HANDOFF]]"}' } }],
    })
    expect(result).toEqual({ text: '{"a":"[[HANDOFF]]"}', usage: null })
    expect(body).toMatchObject({
      max_completion_tokens: 4096,
      response_format: { type: 'json_schema', json_schema: { strict: true, schema } },
    })
  })

  it('has Anthropic enforce the schema, and takes its last word', async () => {
    const { result, body } = await call('anthropic', {
      content: [
        { type: 'text', text: 'Let me see.' },
        { type: 'text', text: '{}' },
      ],
      stop_reason: 'end_turn',
    })
    expect(result).toMatchObject({ text: '{}' })
    expect(body).toMatchObject({
      max_tokens: 4096,
      output_config: { format: { type: 'json_schema', schema } },
    })
  })

  it.each([
    ['claude-haiku-5-5', 'high'],
    ['claude-sonnet-5', 'high'],
    ['claude-haiku-4-5', undefined],
    ['claude-3-5-sonnet-20241022', undefined],
  ])('has %s think as hard as asked, if it can', async (model, effort) => {
    const { body } = await call(
      'anthropic',
      { content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' },
      { model, effort: 'high' },
    )
    expect(body.output_config).toEqual({ effort, format: { type: 'json_schema', schema } })
  })

  it.each(['max_tokens', 'refusal', 'schema_enforcement_failed'])(
    'refuses an Anthropic reply that stopped for %s: the schema does not hold',
    async (stop_reason) => {
      const { result } = await call('anthropic', { content: [{ type: 'text', text: '{"a":' }], stop_reason })
      expect(result).toMatchObject({ code: 'incomplete_response' })
    },
  )

  it('sends OpenAI-compatible servers nothing they may not support', async () => {
    const { body } = await call('openai_compatible', { choices: [{ message: { content: '{}' } }] })
    expect(body.max_tokens).toBe(4096)
    expect(body).not.toHaveProperty('response_format')
  })

  it('leaves ordinary replies as they were', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ content: [{ type: 'text', text: 'Hi' }], stop_reason: 'end_turn' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      generateReply({ config: config({ provider: 'anthropic' }), systemPrompt: 's', messages: args.messages }),
    ).resolves.toMatchObject({ text: 'Hi' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('output_config')
  })
})
