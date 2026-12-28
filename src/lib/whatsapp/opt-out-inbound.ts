import type { SupabaseClient } from '@supabase/supabase-js';
import { applyLeadOutcome } from '@/lib/ai/lead-agent/outcome';
import { leadAgentRuns } from '@/lib/ai/lead-agent/takeover';
import { findExistingContact } from '@/lib/contacts/dedupe';
import { engineSendText } from '@/lib/flows/meta-send';
import { notifyWroteAgain } from '@/lib/notifications/sending-alerts';
import {
  isMarketing,
  isSilenced,
  liftOptOut,
  mayBeAnswered,
  optOutRequest,
  recordOptOut,
  type OptOut,
} from './opt-out';
import { loadSendingRules } from './sending-rules';

// What the WhatsApp webhook does about a STOP (rules and mark: ./opt-out).

export interface InboundMessage {
  accountId: string;
  /** The WhatsApp config owner, for the audit columns of the goodbye. */
  userId: string;
  conversationId: string;
  contact: OptOut & { id: string };
  text: string | null;
  /** A tap says what the business wrote on the button. */
  isTap: boolean;
  /** The time of the message in the chat, ISO. */
  receivedAt: string;
}

/**
 * Returns whether bots must leave this message alone: it asks us to stop, or
 * comes from someone who had. Never throws. Call it once the message is
 * stored and its conversation re-opened.
 */
export async function applyInboundOptOut(
  db: SupabaseClient,
  message: InboundMessage
): Promise<boolean> {
  const { accountId, conversationId, contact, receivedAt } = message;
  if (await asksToStop(db, message)) {
    if (await recordForSure(db, message)) await settle(db, message);
    return true;
  }
  if (!isSilenced(contact)) return false;
  const since = contact.opted_out_at as string;
  if (mayBeAnswered(contact, receivedAt)) {
    await notifyWroteAgain(db, {
      accountId,
      conversationId,
      contactId: contact.id,
      since,
    });
  }
  return true;
}

async function asksToStop(
  db: SupabaseClient,
  message: InboundMessage
): Promise<boolean> {
  const request = optOutRequest(message.text);
  // "Annulla" on a button is about whatever the button is for.
  if (request !== 'unsure' || message.isTap) return request === 'yes';
  try {
    return await answersMarketing(db, message);
  } catch (err) {
    console.error('[opt-out] last message not read:', err);
    return false;
  }
}

/** Is a marketing template the last thing we sent them? */
async function answersMarketing(
  db: SupabaseClient,
  { accountId, conversationId, contact }: InboundMessage
): Promise<boolean> {
  const [message, broadcast] = await Promise.all([
    db
      .from('messages')
      .select('template_name, created_at')
      .eq('conversation_id', conversationId)
      .neq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    // Broadcasts leave no message in the chat.
    db
      .from('broadcast_recipients')
      .select('sent_at, broadcasts!inner(account_id, template_name)')
      .eq('contact_id', contact.id)
      .eq('broadcasts.account_id', accountId)
      .not('sent_at', 'is', null)
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (message.error) throw message.error;
  if (broadcast.error) throw broadcast.error;

  const written = message.data;
  const sent = broadcast.data;
  const campaign = [sent?.broadcasts ?? []].flat()[0] as
    { template_name: string } | undefined;
  const lastIsCampaign =
    campaign &&
    (!written || Date.parse(sent!.sent_at) > Date.parse(written.created_at));
  const template = lastIsCampaign
    ? campaign.template_name
    : written?.template_name;
  if (!template) return false;

  const { data, error } = await db
    .from('message_templates')
    .select('category')
    .eq('account_id', accountId)
    .eq('name', template)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return isMarketing(data?.category);
}

/** Waits between attempts: a STOP is worth a slow webhook. */
const RECORD_RETRY_MS = [500, 2_000];

async function recordForSure(
  db: SupabaseClient,
  { accountId, contact, receivedAt }: InboundMessage
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await recordOptOut(db, {
        accountId,
        contactId: contact.id,
        via: 'message',
        at: receivedAt,
      });
    } catch (err) {
      if (attempt === RECORD_RETRY_MS.length) {
        console.error('[opt-out] STOP NOT RECORDED, contact', contact.id, err);
        return false;
      }
      await new Promise((r) => setTimeout(r, RECORD_RETRY_MS[attempt]));
    }
  }
}

/**
 * End what was going on with them. The mark already keeps everything from
 * writing, so each step is best effort.
 */
async function settle(
  db: SupabaseClient,
  message: InboundMessage
): Promise<void> {
  const { accountId, userId, conversationId } = message;
  const contactId = message.contact.id;
  const now = new Date().toISOString();

  const steps: [string, () => Promise<unknown>][] = [
    ['flows', () => cancelFlows(db, { accountId, contactId })],
    [
      'goodbye',
      async () => {
        const { optOutReply } = await loadSendingRules(db, accountId);
        if (!optOutReply) return;
        await engineSendText({
          accountId,
          userId,
          conversationId,
          contactId,
          text: optOutReply,
          goodbye: true,
        });
      },
    ],
    [
      'conversation',
      async () => {
        const { error } = await db
          .from('conversations')
          .update({ status: 'closed' })
          .eq('id', conversationId)
          .is('assigned_agent_id', null);
        if (error) throw error;
        // Whoever has it open sees that they can no longer write.
        const moved = await db
          .from('conversations')
          .update({ updated_at: now })
          .eq('id', conversationId);
        if (moved.error) throw moved.error;
      },
    ],
    [
      'lead agent',
      async () => {
        if (!(await leadAgentRuns(db, accountId))) return;
        // The same end as when the agent itself understands it.
        const { error } = await db.from('ai_lead_states').upsert(
          {
            conversation_id: conversationId,
            account_id: accountId,
            outcome: 'opted_out',
            handoff_reason: null,
            updated_at: now,
          },
          { onConflict: 'conversation_id' }
        );
        if (error) throw error;
        const paused = await db
          .from('conversations')
          .update({ ai_autoreply_disabled: true })
          .eq('id', conversationId);
        if (paused.error) throw paused.error;
        await applyLeadOutcome(db, {
          accountId,
          conversationId,
          contactId,
          outcome: 'opted_out',
        });
      },
    ],
  ];
  for (const [name, step] of steps) {
    await step().catch((err) => console.error(`[opt-out] ${name}:`, err));
  }
}

/** A flow waiting for an answer would take the next message for it. */
export async function cancelFlows(
  db: SupabaseClient,
  args: { accountId: string; contactId: string }
): Promise<void> {
  const { error } = await db
    .from('flow_runs')
    .update({
      status: 'cancelled',
      ended_at: new Date().toISOString(),
      end_reason: 'opted_out',
    })
    .eq('account_id', args.accountId)
    .eq('contact_id', args.contactId)
    .eq('status', 'active');
  if (error) throw error;
}

/** Meta's code for a marketing message the recipient does not want. */
export const MARKETING_REFUSED_CODE = 131050;

/**
 * Someone turned our marketing off, or on again, in WhatsApp itself. Best
 * effort: Meta enforces it on its side too.
 */
export async function applyMarketingPreference(
  db: SupabaseClient,
  args: {
    accountId: string;
    phone?: string | null;
    waUserId?: string | null;
    wanted: boolean;
    at?: string;
  }
): Promise<void> {
  const { accountId, wanted, at } = args;
  try {
    const contactId = await findContactId(db, args);
    if (!contactId) return;
    if (wanted) await liftOptOut(db, { accountId, contactId, via: 'whatsapp' });
    else await recordOptOut(db, { accountId, contactId, via: 'whatsapp', at });
  } catch (err) {
    console.error('[opt-out] marketing preference not recorded:', err);
  }
}

async function findContactId(
  db: SupabaseClient,
  {
    accountId,
    phone,
    waUserId,
  }: { accountId: string; phone?: string | null; waUserId?: string | null }
): Promise<string | null> {
  if (waUserId) {
    const { data, error } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('wa_user_id', waUserId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data.id;
  }
  if (!phone) return null;
  return (await findExistingContact(db, accountId, phone))?.id ?? null;
}
