import type { SupabaseClient } from '@supabase/supabase-js';
import { announceCall, bookCall } from '@/lib/calendar/appointments';
import { nextAppointment } from '@/lib/calendar/next-appointment';
import { callTime } from '@/lib/calendar/openings';
import { loadAccountMetaCredentials } from '@/lib/flows/meta-send';
import { getT } from '@/lib/i18n/translate';
import { notifyLeadOutcome } from '@/lib/notifications/lead-outcome';
import { notifyAiStopped } from '@/lib/notifications/sending-alerts';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { assertUnderDailyLimit } from '@/lib/whatsapp/daily-limit';
import { MetaApiError, sendTypingIndicator } from '@/lib/whatsapp/meta-api';
import {
  isSilenced,
  OPT_OUT_COLUMNS,
  OptedOutError,
  type OptOut,
} from '@/lib/whatsapp/opt-out';
import {
  assertWithinHours,
  canWriteFreely,
  isWithinHours,
  loadSendingRules,
  NotYetError,
} from '@/lib/whatsapp/sending-rules';
import { supabaseAdmin } from '../admin-client';
import { loadAiConfig } from '../config';
import { handOffConversation } from '../handoff';
import { AiError, type AiConfig, type AiUsage } from '../types';
import { logAiUsage } from '../usage';
import {
  loadLeadCalendar,
  loadMissedCall,
  type LeadCalendar,
} from './calendar';
import { loadLeadFacts, loadLeadKnowledge } from './context';
import type { LeadOutcome, LeadProfile } from './decision';
import { typingMs, type LeadMessage } from './messages';
import { applyLeadOutcome, handoffNote, type FinalOutcome } from './outcome';
import { LeadSendError, sendLeadMessage, toTemplateMessage } from './send';
import { loadTranscript } from './transcript';
import { decideLeadTurn, decideNudge, type LeadTurn } from './turn';

// Runs the lead agent's turns from the `ai_turn_jobs` queue (migration 078,
// which also explains the phases, 084 and 086). A turn that fails is tried
// again; one that keeps failing goes to a person. A lead is never left
// waiting without anybody knowing.
//
// A nudge is a turn nobody is waiting for: the agent writes first. So it
// gives way to anything else, and if it fails nobody is told.
//
// After a missed call (migration 087) the agent writes first too, but
// because somebody asked for it: a turn like the others, only that it waits
// for the hours, and once WhatsApp wants a template it sends that one.

/** People send one thought over several messages: wait for the rest. */
export const LEAD_TURN_DEBOUNCE_MS = 5_000;

/** Waits between attempts: about a quarter of an hour in all. */
const RETRY_DELAYS_MS = [15_000, 60_000, 4 * 60_000, 10 * 60_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const RATE_LIMIT_DELAY_MS = 30_000;
/** A voice note queues its own turn once it is text: this is the fallback. */
const LISTENING_DELAY_MS = 15_000;

interface TurnJob {
  job_id: string;
  account_id: string;
  conversation_id: string;
  phase: 'decide' | 'nudge' | 'send' | 'effects';
  attempts: number;
  messages: LeadMessage[] | null;
  /** How many of them have left for sure. */
  sent: number;
  /** Null until it is decided, and all along for a nudge. */
  outcome: LeadOutcome | null;
  created_at: string;
  /** Claimed after the process running it died. In `send`, also set once the
   *  next message has left: either way it may be out, so check first. */
  interrupted: boolean;
  /** What the reply answers, for the typing indicator. Lost in a restart. */
  inboundId?: string | null;
}

/** The job to carry on with, or null when there is nothing more to do now. */
type Next = Promise<TurnJob | null>;

/** What the model read is no longer the whole chat. */
class ChatMovedOnError extends Error {}

export async function enqueueLeadTurn(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string }
): Promise<void> {
  const { error } = await db.rpc('enqueue_ai_turn', {
    p_account_id: args.accountId,
    p_conversation_id: args.conversationId,
    p_delay_ms: LEAD_TURN_DEBOUNCE_MS,
  });
  if (error) throw error;
}

/**
 * The last thing they wrote is still to be answered, even if a turn went over
 * it: its reply never left, or it passed the chat on without a word.
 */
export async function reopenLastMessage(
  db: SupabaseClient,
  conversationId: string
): Promise<void> {
  const inbound = await countInbound(db, conversationId);
  const { error } = await db
    .from('ai_lead_states')
    .update({ answered_inbound: inbound - 1 })
    .eq('conversation_id', conversationId)
    .gte('answered_inbound', inbound);
  if (error) throw error;
}

/**
 * Queue a turn for whoever wrote a few minutes ago and has none: we stopped,
 * for a release say, between taking the message and asking for its answer.
 */
export async function queueLostTurns(db: SupabaseClient): Promise<void> {
  const { data, error } = await db.rpc('enqueue_lost_ai_turns');
  if (error) throw error;
  if (data) console.warn('[lead agent] messages left without a turn:', data);
}

/**
 * Run due turns until none is left, or none can start within `budgetMs`.
 * Returns how many ran. With a `conversationId`, only that conversation's.
 */
export async function runDueLeadTurns(
  opts: {
    conversationId?: string;
    concurrency?: number;
    budgetMs?: number;
  } = {}
): Promise<number> {
  const { conversationId, concurrency = 1, budgetMs = Infinity } = opts;
  const db = supabaseAdmin();
  const deadline = Date.now() + budgetMs;
  let ran = 0;
  while (Date.now() < deadline) {
    const { data, error } = await db.rpc('claim_ai_turn_jobs', {
      p_limit: concurrency,
      p_conversation_id: conversationId ?? null,
    });
    if (error) throw error;
    const jobs = (data ?? []) as TurnJob[];
    if (jobs.length === 0) break;
    await Promise.all(jobs.map((job) => runJob(db, job)));
    ran += jobs.length;
  }
  return ran;
}

const PHASES: Record<
  TurnJob['phase'],
  (db: SupabaseClient, job: TurnJob) => Next
> = { decide, nudge: decide, send, effects };

function isNudge(job: TurnJob): boolean {
  return job.phase === 'nudge' || (job.phase === 'send' && !job.outcome);
}

async function runJob(db: SupabaseClient, job: TurnJob): Promise<void> {
  let current: TurnJob | null = job;
  try {
    while (current) {
      const running: TurnJob = current;
      current = await PHASES[running.phase](db, running).catch((err) =>
        recover(db, running, err)
      );
    }
  } catch (err) {
    // The database itself is failing: the job stays `running` and is
    // claimed again after a few minutes.
    console.error('[lead agent] job left for later:', job.job_id, err);
  }
}

// ------------------------------------------------------------
// decide and nudge: ask the model, then commit unless the chat moved on
// ------------------------------------------------------------
async function decide(db: SupabaseClient, job: TurnJob): Next {
  // Only a turn that kept taking the process down with it gets this far.
  if (job.attempts > MAX_ATTEMPTS) throw new Error('too many attempts');
  const accountId = job.account_id;
  const conversationId = job.conversation_id;
  const writesFirst = isNudge(job);

  const [config, conversation] = await Promise.all([
    loadAiConfig(accountId),
    loadConversation(db, conversationId),
  ]);
  const contactId = conversation?.contact_id;
  if (
    !config?.autoReplyEnabled ||
    !config.leadAgent ||
    !contactId ||
    askedToStop(conversation, job) ||
    isHandedOver(conversation) ||
    (await inActiveFlow(db, accountId, contactId)) ||
    (writesFirst && !(await isWithinSendingHours(db, accountId)))
  ) {
    return end(db, job, 'cancelled');
  }

  // Nudges do not count: they come a few at a time (enqueue_ai_nudges), and
  // must not use up what somebody waiting for an answer may need.
  if (!writesFirst) {
    const limit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount
    );
    if (!limit.success) {
      // Our own brake, not a failure: wait without using up an attempt.
      const waiting = { ...job, attempts: job.attempts - 1 };
      return requeue(db, waiting, RATE_LIMIT_DELAY_MS, 'throttled');
    }
  }

  // Counted before the messages are read. One arriving in between then makes
  // this turn stale, which costs a call; the other way round it would be
  // taken for answered.
  const seenInbound = await countInbound(db, conversationId);

  const [transcript, lead, state, missedCall] = await Promise.all([
    loadTranscript(db, conversationId),
    loadLeadFacts(db, accountId, contactId),
    db
      .from('ai_lead_states')
      .select('profile, answered_inbound, nudges, outcome')
      .eq('conversation_id', conversationId)
      .maybeSingle(),
    loadMissedCall(db, accountId, contactId),
  ]);
  if (state.error) throw state.error;
  // To give us a turn, `mark_call_missed` counts one message less.
  const isMarked = state.data?.outcome === 'missed_call';
  const answered = (state.data?.answered_inbound ?? 0) + (isMarked ? 1 : 0);
  const isWaiting = seenInbound > answered;
  const isAboutCall = isMarked && !isWaiting && missedCall !== null;
  // A new message has a turn of its own, and after one of ours it is no
  // longer time to write first.
  const hasMovedOn =
    isWaiting || timeOf(conversation.last_message_at) > timeOf(job.created_at);
  if (writesFirst ? hasMovedOn : !isWaiting && !isAboutCall) {
    return end(db, job, 'done');
  }
  if (config.transcriptionModel && transcript.listening) {
    const waiting = { ...job, attempts: job.attempts - 1 };
    return requeue(db, waiting, LISTENING_DELAY_MS, 'listening');
  }

  const profile = (state.data?.profile ?? {}) as LeadProfile;
  const next = {
    ...job,
    phase: 'send' as const,
    attempts: 1,
    sent: 0,
    interrupted: false,
    inboundId: transcript.lastInboundId,
  };
  if (isAboutCall) {
    await assertWithinHours(db, accountId);
    if (!canWriteFreely(conversation.last_inbound_at)) {
      const template = config.leadAgent.missedCallTemplate;
      // There was one when the call was marked.
      if (!template) throw new LeadSendError('refused');
      await assertUnderDailyLimit(db, accountId);
      const lead = { accountId, contactId };
      const message = await toTemplateMessage(db, { ...lead, ...template });
      return commit(db, next, {
        ...lead,
        config,
        seenInbound,
        calendar: null,
        decision: {
          outcome: 'continue',
          handoff_reason: '',
          messages: [message],
          profile,
          summary: '',
          call: null,
        },
      });
    }
  }

  // It may still decide not to write.
  if (isWaiting) void showTyping(db, accountId, transcript.lastInboundId);
  const [knowledge, calendar] = await Promise.all([
    loadLeadKnowledge(db, accountId, config, transcript.messages),
    loadLeadCalendar(db, accountId, contactId, new Date()),
  ]);
  const situation = {
    config,
    messages: transcript.messages,
    lead,
    knowledge,
    profile,
    repliesSent: conversation.ai_reply_count,
    calendar,
    missedCall: missedCall?.when,
    onUsage: (usage: AiUsage | null) => void logUsage(db, job, config, usage),
  };
  if (writesFirst) {
    const quietMs = Date.now() - timeOf(conversation.last_inbound_at);
    const messages = await decideNudge(situation, {
      hours: Math.round(quietMs / 3_600_000),
      nth: state.data?.nudges ?? 1,
    });
    await updateJob(db, job, {
      phase: 'send',
      attempts: 1,
      messages,
      sent: 0,
      locked_at: new Date().toISOString(),
    });
    return { ...next, messages };
  }

  const decision = await decideLeadTurn({
    ...situation,
    ...(isAboutCall && {
      initiative: {
        why: 'missed_call',
        wroteSince:
          timeOf(conversation.last_inbound_at) > timeOf(missedCall.start),
      },
    }),
    book: async (from, call) => {
      // The model took its time, and a booking cannot be thrown away like an
      // answer nobody has read.
      const latest = await loadConversation(db, conversationId);
      if (
        !latest ||
        askedToStop(latest, job) ||
        isHandedOver(latest) ||
        (await countInbound(db, conversationId)) > seenInbound
      ) {
        throw new ChatMovedOnError();
      }
      return bookCall(db, from, { accountId, contactId, ...call });
    },
  });
  const { email } = decision.profile;
  if (email && !lead.email) {
    const { error } = await db
      .from('contacts')
      .update({ email })
      .eq('id', contactId);
    if (error) throw error;
  }
  return commit(db, next, {
    accountId,
    contactId,
    config,
    seenInbound,
    calendar,
    decision,
  });
}

/** Record the decision and go on to send it, unless the chat moved on. */
async function commit(
  db: SupabaseClient,
  next: TurnJob,
  turn: {
    accountId: string;
    contactId: string;
    config: AiConfig;
    seenInbound: number;
    calendar: LeadCalendar | null;
    decision: LeadTurn;
  }
): Next {
  const { accountId, contactId, calendar, decision } = turn;
  const note = handoffNote(
    decision,
    calendar && decision.call && callTime(decision.call, calendar.timeZone)
  );
  const { data: verdict, error } = await db.rpc('commit_ai_lead_turn', {
    p_job_id: next.job_id,
    p_seen_inbound: turn.seenInbound,
    p_decision: { ...decision, handoff_note: note },
    p_handoff_agent_id: turn.config.handoffAgentId,
  });
  if (error) throw error;
  // Anything else (a newer message, a person stepping in) already settled
  // the job in the database.
  if (verdict !== 'send') {
    // Booked a moment before the agent was stopped: nobody else will say so.
    if (verdict === 'stopped' && decision.call && !calendar?.appointment) {
      const call = { accountId, contactId, start: decision.call };
      await announceCall(db, 'appointment_booked', call);
    }
    return null;
  }
  return { ...next, messages: decision.messages, outcome: decision.outcome };
}

function logUsage(
  db: SupabaseClient,
  job: TurnJob,
  config: AiConfig,
  usage: AiUsage | null
): Promise<void> {
  return logAiUsage(db, {
    accountId: job.account_id,
    conversationId: job.conversation_id,
    mode: 'auto_reply',
    provider: config.provider,
    model: config.model,
    usage,
  });
}

/** "Typing…" for a moment. Cosmetic: the reply never waits for it. */
async function showTyping(
  db: SupabaseClient,
  accountId: string,
  messageId: string | null | undefined
): Promise<void> {
  if (!messageId) return;
  try {
    const credentials = await loadAccountMetaCredentials(db, accountId);
    await sendTypingIndicator({ ...credentials, messageId });
  } catch (err) {
    console.warn('[lead agent] typing indicator failed (continuing):', err);
  }
}

// ------------------------------------------------------------
// send: one message after the other, each at most once (see ./send)
// ------------------------------------------------------------
async function send(db: SupabaseClient, job: TurnJob): Next {
  // None at all when the agent finds nothing to say.
  const messages = job.messages ?? [];
  while (job.sent < messages.length) {
    const message = messages[job.sent];
    if (job.interrupted) {
      if (!(await wasRecorded(db, job, message.text))) {
        throw new LeadSendError('uncertain');
      }
    } else {
      const conversation = await loadConversation(db, job.conversation_id);
      if (!conversation?.contact_id || askedToStop(conversation, job)) {
        return end(db, job, 'cancelled');
      }
      if (await isOvertaken(db, job, conversation)) break;
      await sendLeadMessage(db, {
        accountId: job.account_id,
        conversationId: job.conversation_id,
        contactId: conversation.contact_id,
        message,
        goodbye: job.outcome === 'opted_out',
      });
      job.interrupted = true;
    }

    const next = messages[job.sent + 1];
    if (!next) break;
    void showTyping(db, job.account_id, job.inboundId);
    await new Promise((resolve) => setTimeout(resolve, typingMs(next)));
    // Only now: a crash during the pause leaves nothing in doubt.
    const sent = job.sent + 1;
    await updateJob(db, job, { sent, locked_at: new Date().toISOString() });
    job.sent = sent;
    job.interrupted = false;
  }
  return closeTurn(db, job);
}

/** Somebody wrote meanwhile, and what is left to send comes too late. */
async function isOvertaken(
  db: SupabaseClient,
  job: TurnJob,
  conversation: ConversationRow
): Promise<boolean> {
  // After a final outcome the agent is off and a person may be assigned
  // already: only something they wrote makes the closing words pointless.
  const goesOn = isNudge(job) || job.outcome === 'continue';
  if (goesOn && isHandedOver(conversation)) return true;
  if (isNudge(job)) {
    if (!(await isWithinSendingHours(db, job.account_id))) return true;
  } else if (job.sent === 0 && job.attempts === 1) {
    // Committed a moment ago: the database has just checked.
    return false;
  }
  if (await personWroteSince(db, job)) return true;
  // The lead: the turn of that message starts from what they have read. When
  // the chat is over there is no other turn, so they get to the end of it.
  return goesOn && (await hasUnanswered(db, job.conversation_id));
}

async function hasUnanswered(
  db: SupabaseClient,
  conversationId: string
): Promise<boolean> {
  const [inbound, state] = await Promise.all([
    countInbound(db, conversationId),
    db
      .from('ai_lead_states')
      .select('answered_inbound')
      .eq('conversation_id', conversationId)
      .maybeSingle(),
  ]);
  if (state.error) throw state.error;
  return inbound > (state.data?.answered_inbound ?? 0);
}

async function wasRecorded(
  db: SupabaseClient,
  job: TurnJob,
  text: string
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('content_text')
    .eq('conversation_id', job.conversation_id)
    .eq('sender_type', 'bot')
    .gte('created_at', job.created_at);
  if (error) throw error;
  // Compared here: a long reply would not fit in the URL of the query.
  return (data ?? []).some((m) => m.content_text === text);
}

async function personWroteSince(
  db: SupabaseClient,
  job: TurnJob
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', job.conversation_id)
    .eq('sender_type', 'agent')
    .gte('created_at', job.created_at)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** The reply is settled: go on to the effects if the conversation is over. */
async function closeTurn(db: SupabaseClient, job: TurnJob): Next {
  return job.outcome && job.outcome !== 'continue'
    ? toEffects(db, job, job.outcome)
    : end(db, job, 'done');
}

// ------------------------------------------------------------
// effects: tag, deal, alerts
// ------------------------------------------------------------
async function effects(db: SupabaseClient, job: TurnJob): Next {
  const conversation = await loadConversation(db, job.conversation_id);
  if (!conversation?.contact_id || askedToStop(conversation, job)) {
    return end(db, job, 'cancelled');
  }
  const lead = {
    accountId: job.account_id,
    conversationId: job.conversation_id,
    contactId: conversation.contact_id,
    outcome: job.outcome as FinalOutcome,
  };

  let failure: unknown = null;
  try {
    await applyLeadOutcome(db, lead);
  } catch (err) {
    if (job.attempts < MAX_ATTEMPTS) throw err;
    console.error('[lead agent] outcome not fully recorded:', job.job_id, err);
    failure = err;
  }
  // Last, so that a retry does not alert twice; and always, because a lead
  // whose deal could not be written needs a person even more.
  if (lead.outcome === 'needs_human') {
    await notifyLeadOutcome(db, { ...lead, alert: 'lead_needs_human' });
  } else if (lead.outcome === 'qualified') {
    const call = await nextAppointment(db, lead.contactId);
    if (call?.status === 'booked') {
      const start = call.starts_at;
      await announceCall(db, 'appointment_booked', { ...lead, start });
    } else {
      await notifyLeadOutcome(db, { ...lead, alert: 'lead_qualified' });
    }
  }
  return failure
    ? end(db, job, 'failed', errorCode(failure))
    : end(db, job, 'done');
}

// ------------------------------------------------------------
// When a phase fails
// ------------------------------------------------------------
async function recover(db: SupabaseClient, job: TurnJob, err: unknown): Next {
  // The STOP came in while the reply was on its way out.
  if (err instanceof OptedOutError) return end(db, job, 'cancelled');
  // From the start again, where a STOP or a person ends it.
  if (err instanceof ChatMovedOnError) {
    return requeue(db, { ...job, attempts: job.attempts - 1 }, 0, 'stale');
  }
  if (err instanceof NotYetError && job.phase === 'decide') {
    const waiting = { ...job, attempts: job.attempts - 1 };
    return requeue(db, waiting, err.until.getTime() - Date.now(), 'not_yet');
  }
  const code = errorCode(err);
  console.error(
    `[lead agent] ${job.phase} failed (attempt ${job.attempts}, ${code}):`,
    job.job_id,
    err
  );
  // The turn is tried again all the same: they may put it right meanwhile.
  await notifyAiStopped(db, job.account_id, err);
  let failure = err instanceof LeadSendError ? err.failure : 'retry';
  const triesLeft = job.attempts < MAX_ATTEMPTS;
  if (failure === 'retry' && job.phase === 'send' && job.interrupted) {
    // The message may be out and only the bookkeeping failed. Queued again it
    // would be sent again: leave the job as a crash would, to be checked.
    if (triesLeft) throw err;
    failure = 'uncertain';
  }
  if (failure === 'retry' && triesLeft) {
    return requeue(db, job, RETRY_DELAYS_MS[job.attempts - 1], code);
  }
  if (job.phase === 'effects' || isNudge(job)) {
    return end(db, job, 'failed', code);
  }
  return giveUp(db, job, failure);
}

/** Nothing more the agent can do: tell a person exactly where things stand. */
async function giveUp(
  db: SupabaseClient,
  job: TurnJob,
  failure: LeadSendError['failure']
): Next {
  const conversation = await loadConversation(db, job.conversation_id);
  if (!conversation || askedToStop(conversation, job)) {
    return end(db, job, 'cancelled');
  }

  const state = await db
    .from('ai_lead_states')
    .select('summary, outcome')
    .eq('conversation_id', job.conversation_id)
    .maybeSingle();
  if (state.error) throw state.error;
  const t = getT('Handoff');
  const missing = (job.messages ?? []).slice(job.sent).map((m) => m.text);
  const problem =
    job.phase === 'decide'
      ? t(
          state.data?.outcome === 'missed_call'
            ? 'missedCallNotSent'
            : 'aiUnavailable'
        )
      : t(failure === 'uncertain' ? 'replyUncertain' : 'replyNotSent', {
          reply: missing.join(' '),
        });

  if (job.outcome && job.outcome !== 'continue') {
    // Already handed over at commit: only the note is missing a piece.
    const { error } = await db
      .from('conversations')
      .update({
        ai_handoff_summary: [problem, conversation.ai_handoff_summary]
          .filter(Boolean)
          .join(' '),
      })
      .eq('id', job.conversation_id);
    if (error) throw error;
    return toEffects(db, job, job.outcome);
  }

  // Not loadAiConfig: an unreadable key may be why we are here.
  const config = await db
    .from('ai_configs')
    .select('handoff_agent_id')
    .eq('account_id', job.account_id)
    .maybeSingle();
  if (config.error) throw config.error;
  // A person has the chat already. Unless it was us, in a run cut short
  // below: the outcome, written first, tells the two apart.
  if (isHandedOver(conversation) && state.data?.outcome !== 'needs_human') {
    return end(db, job, 'cancelled');
  }
  const { error } = await db.from('ai_lead_states').upsert(
    {
      conversation_id: job.conversation_id,
      account_id: job.account_id,
      outcome: 'needs_human',
      handoff_reason: problem,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'conversation_id' }
  );
  if (error) throw error;
  await handOffConversation(db, {
    conversationId: job.conversation_id,
    summary: [problem, state.data?.summary].filter(Boolean).join(' '),
    agentId: config.data?.handoff_agent_id ?? null,
  });
  return toEffects(db, job, 'needs_human');
}

/** Category only: neither provider text nor customer data is stored. */
function errorCode(err: unknown): string {
  if (err instanceof LeadSendError) {
    const { cause, failure } = err;
    return cause instanceof MetaApiError
      ? `meta_${cause.code ?? cause.httpStatus}`
      : `send_${failure}`;
  }
  if (err instanceof AiError) return err.code;
  return (err as { code?: string } | null)?.code ?? 'internal';
}

// ------------------------------------------------------------
// Small database steps
// ------------------------------------------------------------
interface ConversationRow {
  contact_id: string | null;
  assigned_agent_id: string | null;
  ai_autoreply_disabled: boolean;
  ai_reply_count: number;
  ai_handoff_summary: string | null;
  last_inbound_at: string | null;
  last_message_at: string | null;
  contact: OptOut | null;
}

const timeOf = (at: string | null) => (at ? Date.parse(at) : 0);

async function loadConversation(
  db: SupabaseClient,
  conversationId: string
): Promise<ConversationRow | null> {
  const { data, error } = await db
    .from('conversations')
    .select(
      `contact_id, assigned_agent_id, ai_autoreply_disabled, ai_reply_count, ai_handoff_summary, last_inbound_at, last_message_at, contact:contacts(${OPT_OUT_COLUMNS})`
    )
    .eq('id', conversationId)
    .maybeSingle();
  if (error) throw error;
  return data as unknown as ConversationRow | null;
}

/**
 * They wrote STOP since: the turn ends there, whatever it was up to. Except
 * the one that understood it, which still says goodbye.
 */
function askedToStop(conversation: ConversationRow, job: TurnJob): boolean {
  return isSilenced(conversation.contact) && job.outcome !== 'opted_out';
}

/** A person owns the chat, or the agent was switched off there. */
function isHandedOver(conversation: ConversationRow): boolean {
  return (
    conversation.ai_autoreply_disabled ||
    conversation.assigned_agent_id !== null
  );
}

async function isWithinSendingHours(
  db: SupabaseClient,
  accountId: string
): Promise<boolean> {
  return isWithinHours(await loadSendingRules(db, accountId), new Date());
}

async function countInbound(
  db: SupabaseClient,
  conversationId: string
): Promise<number> {
  const { count, error } = await db
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer');
  if (error) throw error;
  return count ?? 0;
}

async function inActiveFlow(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<boolean> {
  const { data, error } = await db
    .from('flow_runs')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'active')
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

async function updateJob(
  db: SupabaseClient,
  job: TurnJob,
  patch: Record<string, unknown>
): Promise<void> {
  const { error } = await db
    .from('ai_turn_jobs')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', job.job_id);
  if (error) throw error;
}

async function end(
  db: SupabaseClient,
  job: TurnJob,
  status: 'done' | 'failed' | 'cancelled',
  lastError: string | null = null
): Promise<null> {
  await updateJob(db, job, { status, messages: null, last_error: lastError });
  return null;
}

async function toEffects(
  db: SupabaseClient,
  job: TurnJob,
  outcome: FinalOutcome
): Next {
  await updateJob(db, job, {
    phase: 'effects',
    attempts: 1,
    messages: null,
    outcome,
    locked_at: new Date().toISOString(),
  });
  return {
    ...job,
    phase: 'effects',
    attempts: 1,
    messages: null,
    outcome,
    interrupted: false,
  };
}

async function requeue(
  db: SupabaseClient,
  job: TurnJob,
  delayMs: number,
  lastError: string
): Next {
  try {
    await updateJob(db, job, {
      status: 'queued',
      attempts: job.attempts,
      run_at: new Date(Date.now() + delayMs).toISOString(),
      last_error: lastError,
    });
    return null;
  } catch (err) {
    // A newer message already queued its own turn: that one takes over.
    if ((err as { code?: string }).code === '23505') return closeTurn(db, job);
    throw err;
  }
}
