import type { SupabaseClient } from '@supabase/supabase-js';
import { isPlaceholderContactName } from '@/lib/whatsapp/wa-identity';
import { retrieveKnowledge } from '../knowledge';
import type { AiConfig, ChatMessage } from '../types';
import type { LeadFacts } from './prompt';

// What the lead agent is told besides the conversation itself. Read
// errors throw: answering without the price list would look like an
// answer, while a failed turn is simply retried.

const MAX_ANSWERS = 30;
const MAX_ANSWER_CHARS = 300;

function clip(value: unknown): unknown {
  return typeof value === 'string' ? value.slice(0, MAX_ANSWER_CHARS) : value;
}

export async function loadLeadFacts(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<LeadFacts> {
  const [contact, intake] = await Promise.all([
    db
      .from('contacts')
      .select('name, phone, email, wa_username, wa_user_id, referral_source')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle(),
    db
      .from('lead_intakes')
      .select('form_name, campaign_name, segment, name, email, answers')
      .eq('contact_id', contactId)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (contact.error) throw contact.error;
  if (intake.error) throw intake.error;

  const person = contact.data;
  const form = intake.data;
  const ad = person?.referral_source as { headline?: string } | null;
  const answers = Object.entries((form?.answers ?? {}) as object);
  return {
    name:
      form?.name ??
      (person && !isPlaceholderContactName(person) ? person.name : null),
    email: form?.email ?? person?.email ?? null,
    source:
      form?.form_name ??
      form?.campaign_name ??
      form?.segment ??
      ad?.headline ??
      null,
    answers: Object.fromEntries(
      answers.slice(0, MAX_ANSWERS).map(([k, v]) => [k, clip(v)])
    ),
  };
}

export interface LeadKnowledge {
  /** What the model reads. */
  excerpts: string[];
  /** Everything the business wrote: where a link may come from. */
  documents: string[];
}

/** Around 6,000 tokens: above this, only the relevant excerpts are sent. */
const MAX_WHOLE_KB_CHARS = 24_000;
const MAX_EXCERPTS = 8;

/**
 * The whole knowledge base when it is small, which it usually is: the
 * agent then never misses the one line that mattered, and the prompt
 * prefix stays the same from turn to turn, so providers can cache it.
 */
export async function loadLeadKnowledge(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  messages: ChatMessage[]
): Promise<LeadKnowledge> {
  const { data, error } = await db
    .from('ai_knowledge_documents')
    .select('title, content')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true });
  if (error) throw error;

  const documents = ((data ?? []) as { title: string; content: string }[]).map(
    (doc) => `${doc.title}\n${doc.content}`
  );
  const size = documents.reduce((sum, doc) => sum + doc.length, 0);
  if (size <= MAX_WHOLE_KB_CHARS) return { excerpts: documents, documents };

  // The last message alone is often "sì, quello": search with a few.
  const query = messages
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => m.content)
    .join('\n');
  const excerpts = await retrieveKnowledge(
    db,
    accountId,
    config,
    query,
    MAX_EXCERPTS
  );
  return { excerpts, documents };
}
