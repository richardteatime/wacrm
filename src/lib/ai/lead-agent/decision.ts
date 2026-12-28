import { getT } from '@/lib/i18n/translate';
import { AiError } from '../types';

// What the lead agent returns on every turn, and the checks that make it
// safe to act on whichever provider produced it.

export const LEAD_OUTCOMES = [
  'continue',
  'qualified',
  'not_qualified',
  'needs_human',
  'opted_out',
] as const;
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];

const PROFILE_TEXT_FIELDS = {
  name: "The person's name",
  email: 'Email address, exactly as they wrote it',
  company: 'Company or activity',
  role: 'Role, and whether they decide',
  need: 'What they want to achieve',
  current_situation: 'How it works today and what the problem is',
  budget: 'Budget as stated; "non definito" if they do not know',
  urgency: 'Urgency or timing',
  recommended_service: 'The service that fits best',
  notes: 'Anything else useful to the colleague who takes over',
} as const;
type ProfileTextField = keyof typeof PROFILE_TEXT_FIELDS;

const INTEREST_LEVELS = ['low', 'medium', 'high'] as const;
type InterestLevel = (typeof INTEREST_LEVELS)[number];

/** Only what is known: an absent field means "not known yet". */
export type LeadProfile = Partial<Record<ProfileTextField, string>> & {
  /** `budget` as a number, for the deal: words are too free to parse. */
  budget_amount?: number;
  interest_level?: InterestLevel;
};

export interface LeadDecision {
  profile: LeadProfile;
  outcome: LeadOutcome;
  handoff_reason: string;
  reply: string;
  summary: string;
  /** The call they agreed to, "2026-12-29 12:30" in the account's time. */
  call_start: string | null;
}

/** JSON Schema within the subset both OpenAI and Anthropic enforce. */
export const LEAD_DECISION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['profile', 'outcome', 'handoff_reason', 'reply', 'summary'],
  properties: {
    profile: {
      type: 'object',
      additionalProperties: false,
      required: [
        ...Object.keys(PROFILE_TEXT_FIELDS),
        'budget_amount',
        'interest_level',
      ],
      properties: {
        ...Object.fromEntries(
          Object.entries(PROFILE_TEXT_FIELDS).map(([field, description]) => [
            field,
            { type: ['string', 'null'], description },
          ])
        ),
        budget_amount: {
          type: ['number', 'null'],
          description:
            'The figure in budget as a plain number, the lower one of a range; null if they gave none',
        },
        interest_level: {
          anyOf: [
            { type: 'string', enum: [...INTEREST_LEVELS] },
            { type: 'null' },
          ],
        },
      },
    },
    outcome: { type: 'string', enum: [...LEAD_OUTCOMES] },
    handoff_reason: {
      type: 'string',
      description: 'Why a person takes over; empty when outcome is continue',
    },
    reply: { type: 'string', description: 'The WhatsApp message to send' },
    summary: {
      type: 'string',
      description: 'Conversation so far, for the colleague: 2-5 factual lines',
    },
  },
} as const;

/** The same, for an account whose agent can book calls. */
export const LEAD_DECISION_SCHEMA_WITH_CALL = {
  ...LEAD_DECISION_SCHEMA,
  required: [...LEAD_DECISION_SCHEMA.required, 'call_start'],
  properties: {
    ...LEAD_DECISION_SCHEMA.properties,
    call_start: {
      type: ['string', 'null'],
      description:
        'The free time they agreed to, as "YYYY-MM-DD HH:MM"; null until they do',
    },
  },
} as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FIELD_CHARS = 500;
/** What fits in `deals.value`, a NUMERIC(12,2). */
const MAX_AMOUNT = 9_999_999_999;
const MAX_SUMMARY_CHARS = 2000;
/** WhatsApp refuses text bodies above 4096 characters. */
const MAX_REPLY_CHARS = 4000;

function badDecision(): AiError {
  return new AiError(getT('LibErrors')('ai.badDecision'), {
    code: 'bad_decision',
  });
}

/** Providers without schema support wrap JSON in fences or a preamble. */
function readJsonObject(raw: string): Record<string, unknown> {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) throw badDecision();
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw badDecision();
  }
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^null$/i.test(trimmed) ? '' : trimmed.slice(0, max).trimEnd();
}

function readProfile(value: unknown): LeadProfile {
  if (!value || typeof value !== 'object') return {};
  const raw = value as Record<string, unknown>;
  const profile: LeadProfile = {};
  for (const field of Object.keys(PROFILE_TEXT_FIELDS) as ProfileTextField[]) {
    const known = text(raw[field], MAX_FIELD_CHARS);
    if (known) profile[field] = known;
  }
  if (profile.email && !EMAIL_RE.test(profile.email)) delete profile.email;
  const amount = raw.budget_amount;
  if (typeof amount === 'number' && amount > 0 && amount <= MAX_AMOUNT) {
    profile.budget_amount = Math.round(amount * 100) / 100;
  }
  const level = INTEREST_LEVELS.find((l) => l === raw.interest_level);
  if (level) profile.interest_level = level;
  return profile;
}

/** Turn what models write by habit into what WhatsApp displays. */
function toWhatsAppText(reply: string): string {
  return reply
    .replace(/^\s*\[(?:SISTEMA|operatore umano)\]\s*/i, '')
    .replace(/^\s*(?:assistente|assistant|ai|bot)\s*:\s*/i, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1: $2')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+/gm, '')
    .trim()
    .slice(0, MAX_REPLY_CHARS)
    .trimEnd();
}

/**
 * Parse one turn. Throws `AiError('bad_decision')` when there is nothing
 * safe to act on: the caller retries rather than guess.
 */
export function parseLeadDecision(raw: string): LeadDecision {
  const data = readJsonObject(raw);
  const outcome = LEAD_OUTCOMES.find((o) => o === data.outcome);
  if (!outcome) throw badDecision();
  const reply =
    typeof data.reply === 'string' ? toWhatsAppText(data.reply) : '';
  // Silence is fine once a person takes over, never mid-conversation.
  if (outcome === 'continue' && !reply) throw badDecision();
  return {
    profile: readProfile(data.profile),
    outcome,
    handoff_reason:
      outcome === 'continue' ? '' : text(data.handoff_reason, MAX_FIELD_CHARS),
    reply,
    summary: text(data.summary, MAX_SUMMARY_CHARS),
    call_start: text(data.call_start, MAX_FIELD_CHARS) || null,
  };
}

/** What was known stays known, even when the model forgets to repeat it. */
export function mergeProfile(
  known: LeadProfile,
  latest: LeadProfile
): LeadProfile {
  return { ...known, ...latest };
}
