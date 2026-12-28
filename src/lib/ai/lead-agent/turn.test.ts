import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError, type AiConfig, type ChatMessage } from '../types';
import type { LeadDecision } from './decision';
import { UNKNOWN_LEAD } from './prompt';

const generateStructured = vi.hoisted(() => vi.fn());
vi.mock('../generate', () => ({ generateStructured }));

import { decideLeadTurn, type LeadTurnInput } from './turn';

const config: AiConfig = {
  provider: 'openai_compatible',
  model: 'm',
  baseUrl: 'https://ai.test/v1',
  apiKey: 'k',
  systemPrompt: 'Acme fa siti: https://acme.it',
  isActive: true,
  autoReplyEnabled: true,
  autoReplyMaxPerConversation: 12,
  handoffAgentId: null,
  embeddingsApiKey: null,
  leadAgent: { criteria: null, qualifiedStageId: null },
};
const messages: ChatMessage[] = [
  { role: 'user', content: 'ciao, vorrei un sito' },
];
const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };

function answers(...replies: (Partial<LeadDecision> | string)[]) {
  for (const reply of replies) {
    const text =
      typeof reply === 'string'
        ? reply
        : JSON.stringify({
            profile: {},
            outcome: 'continue',
            handoff_reason: '',
            reply: 'Hai già un sito?',
            summary: 'Vuole un sito.',
            ...reply,
          });
    generateStructured.mockResolvedValueOnce({ text, usage });
  }
}
const decide = (over: Partial<LeadTurnInput> = {}) =>
  decideLeadTurn({
    config,
    messages,
    lead: UNKNOWN_LEAD,
    knowledge: { excerpts: [], documents: [] },
    profile: {},
    repliesSent: 0,
    ...over,
  });
const sentMessages = (call: number): ChatMessage[] =>
  generateStructured.mock.calls[call][0].messages;

beforeEach(() => {
  generateStructured.mockReset();
});

describe('decideLeadTurn', () => {
  it('returns the decision with what earlier turns learned', async () => {
    answers({ profile: { need: 'un sito' } });
    const decision = await decide({ profile: { name: 'Marco' } });
    expect(decision).toMatchObject({
      outcome: 'continue',
      reply: 'Hai già un sito?',
      profile: { name: 'Marco', need: 'un sito' },
    });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('asks once more when the answer is unusable, and counts both calls', async () => {
    answers('non è JSON', {});
    const onUsage = vi.fn();
    await expect(decide({ onUsage })).resolves.toMatchObject({
      outcome: 'continue',
    });
    expect(sentMessages(1).at(-1)?.content).toMatch(/^\[SISTEMA\]/);
    expect(onUsage).toHaveBeenCalledTimes(2);
  });

  it('gives up after two unusable answers', async () => {
    answers('no', 'ancora no');
    await expect(decide()).rejects.toMatchObject({ code: 'bad_decision' });
    expect(generateStructured).toHaveBeenCalledTimes(2);
  });

  it('leaves a provider outage to the caller', async () => {
    generateStructured.mockRejectedValue(
      new AiError('giù', { code: 'timeout' })
    );
    await expect(decide()).rejects.toMatchObject({ code: 'timeout' });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('has an invented link corrected', async () => {
    answers(
      { reply: 'Guarda https://acme.it/prezzi' },
      { reply: 'Guarda acme.it' }
    );
    await expect(decide()).resolves.toMatchObject({
      outcome: 'continue',
      reply: 'Guarda acme.it',
    });
    expect(sentMessages(1).at(-1)?.content).toContain('acme.it/prezzi');
  });

  it('never sends an invented link, and calls a person instead', async () => {
    const reply = 'Certo! Eccoli: https://acme.it/lavori. Che sito ti serve?';
    answers({ reply }, { reply });
    const decision = await decide();
    expect(decision.outcome).toBe('needs_human');
    expect(decision.handoff_reason).not.toBe('');
    expect(decision.reply).toBe('Certo! Che sito ti serve?');
  });

  it('keeps an outcome already reached when only the link was wrong', async () => {
    const reply = 'Ti scrive un collega. Intanto: https://acme.it/lavori';
    answers(
      { reply, outcome: 'qualified', handoff_reason: 'ok' },
      { reply, outcome: 'qualified', handoff_reason: 'ok' }
    );
    await expect(decide()).resolves.toMatchObject({
      outcome: 'qualified',
      reply: 'Ti scrive un collega.',
    });
  });

  it.each([
    [
      'the knowledge base',
      { knowledge: { excerpts: [], documents: ['https://acme.it/lavori'] } },
    ],
    [
      'the lead',
      {
        messages: [
          {
            role: 'user' as const,
            content: 'il mio sito: https://acme.it/lavori',
          },
        ],
      },
    ],
  ])('may repeat a link that comes from %s', async (_name, over) => {
    answers({ reply: 'Visto https://acme.it/lavori' });
    await expect(decide(over)).resolves.toMatchObject({ outcome: 'continue' });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('passes the chat to a person with the last reply it may send', async () => {
    answers({}, {});
    await expect(decide({ repliesSent: 10 })).resolves.toMatchObject({
      outcome: 'continue',
    });
    await expect(decide({ repliesSent: 11 })).resolves.toMatchObject({
      outcome: 'needs_human',
      reply: 'Hai già un sito?',
    });
  });
});
