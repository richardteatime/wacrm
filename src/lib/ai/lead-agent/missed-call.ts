import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MISSED_TAG, setCallTag } from '@/lib/calendar/appointments';
import {
  nextAppointment,
  RECENT_CALL_MS,
} from '@/lib/calendar/next-appointment';
import { hasOffer } from '@/lib/sales/after-the-call';
import {
  isSilenced,
  OPT_OUT_COLUMNS,
  refusesTemplate,
  type OptOut,
} from '@/lib/whatsapp/opt-out';
import {
  canWriteFreely,
  loadSendingRules,
  nextOpening,
} from '@/lib/whatsapp/sending-rules';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import type { MessageTemplate } from '@/types';
import { runDueLeadTurns } from './queue';
import type { SavedTemplate } from './saved-template';
import { leadAgentRuns } from './takeover';

// A lead who did not show up for the call. Somebody says so, in the CRM or
// in Cal.com; the agent then takes the chat back and writes first, once, to
// find another time (migration 087). How it writes is up to ./queue.

export interface PastCall {
  id: string;
  accountId: string;
  contactId: string;
  start: string;
}

/** By our id or by Cal.com's. Null when nobody was to show up yet. */
export async function loadPastCall(
  db: SupabaseClient,
  accountId: string,
  column: 'id' | 'external_id',
  value: string
): Promise<PastCall | null> {
  const { data, error } = await db
    .from('appointments')
    .select('id, contact_id, starts_at')
    .eq('account_id', accountId)
    .eq(column, value)
    .in('status', ['booked', 'no_show'])
    .lte('starts_at', new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { id, contact_id: contactId, starts_at: start } = data;
  return { id, accountId, contactId, start };
}

/** Who writes to the lead. `at` is null when they do so right away. */
export type MissedCallPlan =
  | { by: 'agent'; at: string | null }
  | { by: 'template'; at: string | null; template: string }
  | {
      by: null;
      why: 'has_offer' | 'agent_off' | 'opted_out' | 'no_template' | null;
    };

/** What marking this call as missed sets off. */
export async function planMissedCall(
  db: SupabaseClient,
  { accountId, contactId, start }: PastCall,
  now: Date = new Date()
): Promise<MissedCallPlan> {
  const [chat, next, isSold, isOn, settings, rules] = await Promise.all([
    db
      .from('conversations')
      .select(`last_inbound_at, contact:contacts(${OPT_OUT_COLUMNS})`)
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .maybeSingle(),
    nextAppointment(db, contactId, now),
    hasOffer(db, accountId, contactId),
    leadAgentRuns(db, accountId),
    db
      .from('ai_configs')
      .select('missed_call_template')
      .eq('account_id', accountId)
      .maybeSingle(),
    loadSendingRules(db, accountId),
  ]);
  if (chat.error) throw chat.error;
  if (settings.error) throw settings.error;

  // Nowhere to write, nothing left to find, or nobody remembers.
  const isOld = now.getTime() - Date.parse(start) > RECENT_CALL_MS;
  if (!chat.data || next || isOld) return { by: null, why: null };
  if (isSold) return { by: null, why: 'has_offer' };
  if (!isOn) return { by: null, why: 'agent_off' };
  const contact = chat.data.contact as unknown as OptOut | null;
  if (isSilenced(contact)) return { by: null, why: 'opted_out' };

  const opening = nextOpening(rules, now);
  const at = opening > now ? opening.toISOString() : null;
  if (canWriteFreely(chat.data.last_inbound_at, opening)) {
    return { by: 'agent', at };
  }
  const row = await approvedRow(
    db,
    accountId,
    settings.data?.missed_call_template
  );
  if (!row) return { by: null, why: 'no_template' };
  if (refusesTemplate(contact, row.category)) {
    return { by: null, why: 'opted_out' };
  }
  return { by: 'template', at, template: row.name };
}

/** The chosen template, as long as WhatsApp takes it. */
async function approvedRow(
  db: SupabaseClient,
  accountId: string,
  saved: SavedTemplate | null | undefined
): Promise<MessageTemplate | null> {
  if (!saved) return null;
  const { template, language } = saved;
  const { row } = await resolveTemplateRow(db, accountId, template, language);
  return row?.language === language && row.status === 'APPROVED' ? row : null;
}

/** They did not show up. Saying it again changes nothing. */
export async function reportMissedCall(
  db: SupabaseClient,
  call: PastCall
): Promise<void> {
  const { id, accountId, contactId } = call;
  const now = new Date();
  const plan = await planMissedCall(db, call, now);
  // Before the mark: if this fails, there is still something to click on.
  if (!(await nextAppointment(db, contactId, now))) {
    await setCallTag(db, call, MISSED_TAG);
  }
  const at = plan.by && plan.at ? Date.parse(plan.at) : now.getTime();
  const { data: conversationId, error } = await db.rpc('mark_call_missed', {
    p_account_id: accountId,
    p_appointment_id: id,
    p_delay_ms: plan.by ? at - now.getTime() : null,
  });
  if (error) throw error;
  if (!conversationId) return;
  // Not awaited, as in `dispatchInboundToAiReply`. What is not due yet is
  // left to `/api/ai/cron`.
  after(() =>
    runDueLeadTurns({ conversationId }).catch((err) =>
      console.error('[lead agent] turns not run:', err)
    )
  );
}
