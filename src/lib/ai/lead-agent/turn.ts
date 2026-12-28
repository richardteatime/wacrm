import { getT } from '@/lib/i18n/translate';
import { generateStructured } from '../generate';
import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
} from '../types';
import type { LeadKnowledge } from './context';
import {
  LEAD_DECISION_SCHEMA,
  mergeProfile,
  parseLeadDecision,
  type LeadDecision,
  type LeadProfile,
} from './decision';
import { extractLinks, findUnknownLinks, withoutUnknownLinks } from './links';
import { buildLeadSystemPrompt, type LeadFacts } from './prompt';
import { framed } from './transcript';

/** A decision takes a few hundred tokens; the rest is room to think. */
const MAX_DECISION_TOKENS = 4096;
/** The first answer, plus one chance to correct it. */
const MAX_MODEL_CALLS = 2;

export interface LeadTurnInput {
  config: AiConfig;
  /** From `loadTranscript`, oldest first. */
  messages: ChatMessage[];
  lead: LeadFacts;
  knowledge: LeadKnowledge;
  /** What earlier turns learned. */
  profile: LeadProfile;
  repliesSent: number;
  /** Called once per model call, including the ones thrown away. */
  onUsage?: (usage: AiUsage | null) => void;
}

/**
 * One turn of the lead agent: what to answer and what to make of the lead.
 * Reads and writes nothing, so the queue and the playground share it.
 * Throws `AiError` when the provider fails or never gives a usable answer.
 */
export async function decideLeadTurn(
  input: LeadTurnInput
): Promise<LeadDecision> {
  const { config, messages, lead, knowledge, profile, repliesSent } = input;
  const criteria = config.leadAgent?.criteria ?? null;
  const maxReplies = config.autoReplyMaxPerConversation;
  const sentByUs = messages.filter((m) => m.role === 'assistant');
  const systemPrompt = buildLeadSystemPrompt({
    businessContext: config.systemPrompt,
    criteria,
    knowledge: knowledge.excerpts,
    lead,
    profile,
    repliesSent,
    maxReplies,
    linksSent: [
      ...new Set(
        sentByUs.flatMap((m) => extractLinks(m.content).map((l) => l.key))
      ),
    ],
  });
  const linkSources = [
    config.systemPrompt ?? '',
    criteria ?? '',
    ...knowledge.documents,
    JSON.stringify(lead),
    ...messages.map((m) => m.content),
  ];
  const t = getT('Handoff');

  const finish = (decision: LeadDecision): LeadDecision => {
    const outOfReplies =
      decision.outcome === 'continue' && repliesSent + 1 >= maxReplies;
    return {
      ...decision,
      ...(outOfReplies && {
        outcome: 'needs_human' as const,
        handoff_reason: t('reasonLimit'),
      }),
      profile: mergeProfile(profile, decision.profile),
    };
  };

  let correction: string | null = null;
  for (let call = 1; ; call++) {
    const { text, usage } = await generateStructured({
      config,
      systemPrompt,
      messages: framed(
        correction
          ? [...messages, { role: 'user', content: `[SISTEMA] ${correction}` }]
          : messages
      ),
      schema: LEAD_DECISION_SCHEMA,
      maxOutputTokens: MAX_DECISION_TOKENS,
    });
    input.onUsage?.(usage);

    let decision: LeadDecision;
    try {
      decision = parseLeadDecision(text);
    } catch (err) {
      const fixable = err instanceof AiError && err.code === 'bad_decision';
      if (!fixable || call === MAX_MODEL_CALLS) throw err;
      correction =
        "La tua risposta non era utilizzabile. Rispondi di nuovo, solo con l'oggetto JSON richiesto.";
      continue;
    }

    const unknown = findUnknownLinks(decision.reply, linkSources);
    if (unknown.length === 0) return finish(decision);
    if (call < MAX_MODEL_CALLS) {
      correction = `Nella tua risposta c'erano link o indirizzi che l'azienda non ha: ${unknown.join(', ')}. Rispondi di nuovo senza. Se la persona ha chiesto proprio quello, di' che glielo manda un collega e scegli "needs_human".`;
      continue;
    }
    // Still inventing: send the rest, and let a person give the real one.
    return finish({
      ...decision,
      reply: withoutUnknownLinks(decision.reply, linkSources),
      ...(decision.outcome === 'continue' && {
        outcome: 'needs_human' as const,
        handoff_reason: t('reasonLink'),
      }),
    });
  }
}
