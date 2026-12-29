import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AiConfig } from './types'

// Shared, hoisted mock state so the module mocks can close over it.
const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  buildConversationContext: vi.fn(),
  retrieveKnowledge: vi.fn(),
  generateReply: vi.fn(),
  engineSendText: vi.fn(),
  loadAccountMetaCredentials: vi.fn(),
  sendTypingIndicator: vi.fn(),
  after: vi.fn(),
  enqueueLeadTurn: vi.fn(),
  runDueLeadTurns: vi.fn(),
  notifyNoAnswer: vi.fn(),
  notifyAiStopped: vi.fn(),
  state: {
    conv: null as Record<string, unknown> | null,
    /** What the automations did for this contact. */
    runs: [] as {
      trigger_event: string
      created_at: string
      steps_executed: { step_type: string; status: string }[]
    }[],
    claim: true as boolean,
    updatePayload: null as Record<string, unknown> | null,
    updates: [] as { payload: Record<string, unknown>; isNull: string[] }[],
    rpcCalls: [] as { name: string; args: unknown }[],
    latestInbound: [] as { message_id: string }[],
  },
}))

vi.mock('next/server', () => ({ after: h.after }))
vi.mock('./lead-agent/queue', () => ({
  LEAD_TURN_DEBOUNCE_MS: 5000,
  enqueueLeadTurn: h.enqueueLeadTurn,
  runDueLeadTurns: h.runDueLeadTurns,
}))
vi.mock('./config', () => ({ loadAiConfig: h.loadAiConfig }))
vi.mock('./context', () => ({ buildConversationContext: h.buildConversationContext }))
vi.mock('./knowledge', () => ({ retrieveKnowledge: h.retrieveKnowledge }))
vi.mock('./generate', () => ({ generateReply: h.generateReply }))
vi.mock('@/lib/flows/meta-send', () => ({
  engineSendText: h.engineSendText,
  loadAccountMetaCredentials: h.loadAccountMetaCredentials,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTypingIndicator: h.sendTypingIndicator,
}))
vi.mock('@/lib/notifications/sending-alerts', () => ({
  notifyNoAnswer: h.notifyNoAnswer,
  notifyAiStopped: h.notifyAiStopped,
}))
vi.mock('./admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      if (table === 'automation_logs') {
        let triggers: string[] = []
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: (_column: string, types: string[]) => {
            triggers = types
            return chain
          },
          gte: (_column: string, since: string) =>
            Promise.resolve({
              data: h.state.runs.filter(
                (run) =>
                  triggers.includes(run.trigger_event) &&
                  run.created_at >= since,
              ),
              error: null,
            }),
        }
        return chain
      }
      if (table === 'messages') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () =>
            Promise.resolve({ data: h.state.latestInbound, error: null }),
        }
        return chain
      }
      // conversations
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: h.state.conv, error: null }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          h.state.updatePayload = { ...h.state.updatePayload, ...payload }
          const record = { payload, isNull: [] as string[] }
          h.state.updates.push(record)
          const result = Promise.resolve({ error: null })
          const filter = Object.assign(result, {
            is: (column: string) => {
              record.isNull.push(column)
              return result
            },
          })
          return { eq: () => filter }
        },
      }
    },
    rpc: (name: string, args: unknown) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: h.state.claim, error: null })
    },
  }),
}))

import { dispatchInboundToAiReply } from './auto-reply'

const ARGS = {
  accountId: 'acct-1',
  conversationId: 'conv-1',
  contactId: 'contact-1',
  configOwnerUserId: 'user-1',
  inboundMessageId: 'wamid.inbound-1',
  receivedAt: '2026-12-30T10:00:00+00:00',
}

/** An automation run that ends by writing to the contact. */
const ANSWER = {
  trigger_event: 'keyword_match',
  created_at: '2026-12-30T10:00:01+00:00',
  steps_executed: [
    { step_type: 'add_tag', status: 'success' },
    { step_type: 'send_message', status: 'success' },
  ],
}

function aiConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'openai',
    model: 'gpt-test',
    baseUrl: null,
    apiKey: 'sk-test',
    systemPrompt: null,
    isActive: true,
    autoReplyEnabled: true,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
    embeddingsApiKey: null,
    ...overrides,
  }
}

beforeEach(() => {
  h.state.conv = {
    assigned_agent_id: null,
    ai_autoreply_disabled: false,
    ai_reply_count: 0,
  }
  h.state.runs = []
  h.state.claim = true
  h.state.updatePayload = null
  h.state.updates = []
  h.state.rpcCalls = []
  h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
  h.loadAiConfig.mockResolvedValue(aiConfig())
  h.buildConversationContext.mockResolvedValue([{ role: 'user', content: 'hi' }])
  h.retrieveKnowledge.mockResolvedValue([])
  h.generateReply.mockResolvedValue({ text: 'Hello!', handoff: false })
  h.engineSendText.mockResolvedValue({ whatsapp_message_id: 'm1' })
  h.loadAccountMetaCredentials.mockResolvedValue({
    phoneNumberId: 'pn-1',
    accessToken: 'tok',
  })
  h.sendTypingIndicator.mockResolvedValue(undefined)
  h.after.mockReset()
  h.enqueueLeadTurn.mockReset().mockResolvedValue(undefined)
  h.runDueLeadTurns.mockReset().mockResolvedValue(1)
  h.notifyNoAnswer.mockReset().mockResolvedValue(undefined)
  h.notifyAiStopped.mockReset().mockResolvedValue(undefined)
})

describe('dispatchInboundToAiReply — eligibility gates', () => {
  it('claims a slot and sends on the happy path', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toEqual([
      {
        name: 'claim_ai_reply_slot',
        args: { conversation_id: 'conv-1', max_replies: 3 },
      },
    ])
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
  })

  it('grounds the reply in retrieved knowledge', async () => {
    h.retrieveKnowledge.mockResolvedValue(['Returns accepted within 30 days.'])
    await dispatchInboundToAiReply(ARGS)
    expect(h.retrieveKnowledge).toHaveBeenCalled()
    const systemPrompt = h.generateReply.mock.calls[0][0].systemPrompt as string
    expect(systemPrompt).toContain('Returns accepted within 30 days.')
  })

  it('stands down when an automation has answered the message', async () => {
    h.state.runs = [ANSWER]
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })

  it.each([
    ['only tagged the contact', { steps_executed: [{ step_type: 'add_tag', status: 'success' }] }],
    ['failed to send', { steps_executed: [{ step_type: 'send_message', status: 'failed' }] }],
    ['has yet to send', { steps_executed: [{ step_type: 'wait', status: 'success' }] }],
    ['welcomed a new contact', { trigger_event: 'first_inbound_message' }],
    ['answered an earlier message', { created_at: '2026-12-30T09:59:59+00:00' }],
  ])('answers when an automation %s', async (_name, run) => {
    h.state.runs = [{ ...ANSWER, ...run }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('does not send when the atomic slot claim loses the race', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    // It still attempts the claim, but the send is skipped.
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when the slot claim is refused after a human takeover', async () => {
    h.state.claim = false
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('leaves the reply to the newer run when another inbound arrived', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-2' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('replies when the triggering inbound is still the latest', async () => {
    h.state.latestInbound = [{ message_id: 'wamid.inbound-1' }]
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('skips when AI is off / not configured', async () => {
    h.loadAiConfig.mockResolvedValue(null)
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when auto-reply is disabled for the account', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when a human agent is assigned', async () => {
    h.state.conv = {
      assigned_agent_id: 'agent-9',
      ai_autoreply_disabled: false,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply({ ...ARGS, text: 'anybody there?' })
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.notifyNoAnswer).toHaveBeenCalledWith(expect.anything(), {
      accountId: 'acct-1',
      conversationId: 'conv-1',
      contactId: 'contact-1',
      text: 'anybody there?',
    })
  })

  it('skips when auto-reply was disabled on this conversation', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: true,
      ai_reply_count: 0,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.notifyNoAnswer).toHaveBeenCalledTimes(1)
  })

  it('tells nobody about a chat that it answers, or while it is off', async () => {
    await dispatchInboundToAiReply(ARGS)
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    h.state.conv = { assigned_agent_id: 'agent-9', ai_autoreply_disabled: false }
    await dispatchInboundToAiReply(ARGS)
    expect(h.notifyNoAnswer).not.toHaveBeenCalled()
  })

  it('has the reason looked at when the model cannot be reached', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const refused = new Error('no credit left')
    h.generateReply.mockRejectedValue(refused)
    await dispatchInboundToAiReply(ARGS)
    expect(h.notifyAiStopped).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
      refused,
    )
    log.mockRestore()
  })

  it('skips when the per-conversation cap is reached', async () => {
    h.state.conv = {
      assigned_agent_id: null,
      ai_autoreply_disabled: false,
      ai_reply_count: 3,
    }
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
  })

  it('skips when there is nothing to reply to', async () => {
    h.buildConversationContext.mockResolvedValue([])
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — typing indicator (#527)', () => {
  it('shows "typing…" on the inbound wamid before calling the LLM', async () => {
    await dispatchInboundToAiReply(ARGS)
    expect(h.loadAccountMetaCredentials).toHaveBeenCalledWith(
      expect.anything(),
      'acct-1',
    )
    expect(h.sendTypingIndicator).toHaveBeenCalledTimes(1)
    expect(h.sendTypingIndicator).toHaveBeenCalledWith({
      phoneNumberId: 'pn-1',
      accessToken: 'tok',
      messageId: 'wamid.inbound-1',
    })
    // Ordering: the indicator goes out while the customer waits on the
    // model, not after the reply is already generated.
    const typingOrder = h.sendTypingIndicator.mock.invocationCallOrder[0]
    const llmOrder = h.generateReply.mock.invocationCallOrder[0]
    expect(typingOrder).toBeLessThan(llmOrder)
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('still sends the reply when the indicator request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.sendTypingIndicator.mockRejectedValue(new Error('Meta API error: 400'))
    await dispatchInboundToAiReply(ARGS)
    expect(h.generateReply).toHaveBeenCalledTimes(1)
    expect(h.engineSendText).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', text: 'Hello!' }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('typing indicator failed'),
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('still sends the reply when the WhatsApp credentials cannot be loaded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.loadAccountMetaCredentials.mockRejectedValue(
      new Error('WhatsApp not configured for this account'),
    )
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('skips the indicator when no inbound wamid is supplied', async () => {
    const { inboundMessageId: _omit, ...legacyArgs } = ARGS
    void _omit
    await dispatchInboundToAiReply(legacyArgs)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
    expect(h.engineSendText).toHaveBeenCalledTimes(1)
  })

  it('does not fire when a gate short-circuits before the LLM', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ autoReplyEnabled: false }))
    await dispatchInboundToAiReply(ARGS)
    expect(h.sendTypingIndicator).not.toHaveBeenCalled()
    expect(h.loadAccountMetaCredentials).not.toHaveBeenCalled()
  })
})

describe('dispatchInboundToAiReply — handoff', () => {
  it('disables auto-reply, writes a summary, and does not send on handoff', async () => {
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.engineSendText).not.toHaveBeenCalled()
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.state.updatePayload).toMatchObject({ ai_autoreply_disabled: true })
    expect(h.state.updatePayload?.ai_handoff_summary).toContain(
      'AI agent handed off',
    )
    // No handoff target configured → conversation left unassigned.
    expect(h.state.updatePayload).not.toHaveProperty('assigned_agent_id')
  })

  it('routes to the configured handoff agent on handoff', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    expect(h.state.updatePayload).toMatchObject({
      ai_autoreply_disabled: true,
      assigned_agent_id: 'agent-7',
    })
  })

  it('assigns the handoff agent only while the thread is still unassigned', async () => {
    h.loadAiConfig.mockResolvedValue(aiConfig({ handoffAgentId: 'agent-7' }))
    h.generateReply.mockResolvedValue({ text: '', handoff: true })
    await dispatchInboundToAiReply(ARGS)
    const pause = h.state.updates.find((u) => 'ai_autoreply_disabled' in u.payload)
    const assign = h.state.updates.find((u) => 'assigned_agent_id' in u.payload)
    expect(pause?.payload).not.toHaveProperty('assigned_agent_id')
    expect(pause?.isNull).toEqual([])
    expect(assign?.payload).toEqual({ assigned_agent_id: 'agent-7' })
    expect(assign?.isNull).toEqual(['assigned_agent_id'])
  })
})

describe('dispatchInboundToAiReply — qualify mode', () => {
  const lead = { accountId: 'acct-1', conversationId: 'conv-1' }

  beforeEach(() => {
    h.loadAiConfig.mockResolvedValue(
      aiConfig({
        leadAgent: {
          criteria: null,
          qualifiedStageId: null,
          materials: [],
          nudgeHours: [],
          missedCallTemplate: null,
        },
      }),
    )
  })

  it('queues a turn, and runs it after the debounce', async () => {
    vi.useFakeTimers()
    try {
      await dispatchInboundToAiReply(ARGS)
      expect(h.enqueueLeadTurn).toHaveBeenCalledWith(expect.anything(), lead)
      expect(h.generateReply).not.toHaveBeenCalled()

      const background = h.after.mock.calls[0][0]()
      await vi.advanceTimersByTimeAsync(4999)
      expect(h.runDueLeadTurns).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await background
      expect(h.runDueLeadTurns).toHaveBeenCalledWith({ conversationId: 'conv-1' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('listens to taps and media too', async () => {
    await dispatchInboundToAiReply({ ...ARGS, kind: 'tap' })
    await dispatchInboundToAiReply({ ...ARGS, kind: 'other' })
    expect(h.enqueueLeadTurn).toHaveBeenCalledTimes(2)
  })

  it('still answers past the cap: the agent closes the chat itself', async () => {
    h.state.conv = { assigned_agent_id: null, ai_autoreply_disabled: false, ai_reply_count: 3 }
    await dispatchInboundToAiReply(ARGS)
    expect(h.enqueueLeadTurn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a person has the chat', { assigned_agent_id: 'agent-9', ai_autoreply_disabled: false }],
    ['the agent is paused there', { assigned_agent_id: null, ai_autoreply_disabled: true }],
  ])('stays out when %s', async (_name, conv) => {
    h.state.conv = { ...conv, ai_reply_count: 0 }
    await dispatchInboundToAiReply(ARGS)
    expect(h.enqueueLeadTurn).not.toHaveBeenCalled()
  })

  it.each(['new_message_received', 'keyword_match', 'interactive_reply'])(
    'stays out when an automation has answered: %s',
    async (trigger_event) => {
      h.state.runs = [{ ...ANSWER, trigger_event }]
      await dispatchInboundToAiReply(ARGS)
      expect(h.enqueueLeadTurn).not.toHaveBeenCalled()
    },
  )

  it('never throws, even when the queue is unreachable', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.enqueueLeadTurn.mockRejectedValue(new Error('db'))
    await expect(dispatchInboundToAiReply(ARGS)).resolves.toBeUndefined()
    expect(h.after).not.toHaveBeenCalled()
    log.mockRestore()
  })
})

describe('dispatchInboundToAiReply — answer mode', () => {
  it.each(['tap', 'other'] as const)('ignores a message of kind %s', async (kind) => {
    await dispatchInboundToAiReply({ ...ARGS, kind })
    expect(h.generateReply).not.toHaveBeenCalled()
    expect(h.enqueueLeadTurn).not.toHaveBeenCalled()
  })
})
