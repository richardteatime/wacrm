import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveAuditUserId } from '@/lib/api/v1/contacts';
import { resolveImportTagIds } from '@/lib/contacts/resolve-import-tags';
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events';
import { removeContactTag } from '@/lib/contacts/tag-write';
import { getT } from '@/lib/i18n/translate';
import type { LeadDecision, LeadOutcome, LeadProfile } from './decision';

// What a finished conversation leaves in the CRM: a note for the colleague,
// a deal, a tag. A failed step is retried, so each one can run twice with
// the same result.

export type FinalOutcome = Exclude<LeadOutcome, 'continue'>;

export interface FinishedLead {
  accountId: string;
  conversationId: string;
  contactId: string;
  outcome: FinalOutcome;
}

/** Tag names, not labels: automations and filters rely on them. */
export const OUTCOME_TAG: Record<FinalOutcome, string> = {
  qualified: 'lead:qualified',
  not_qualified: 'lead:not-qualified',
  needs_human: 'lead:needs-human',
  opted_out: 'lead:opted-out',
};

const NOTE_KEY: Record<FinalOutcome, string> = {
  qualified: 'noteQualified',
  not_qualified: 'noteNotQualified',
  needs_human: 'noteNeedsHuman',
  opted_out: 'noteOptedOut',
};

/** What the colleague reads above the chat. Empty while it goes on. */
export function handoffNote(
  decision: Pick<LeadDecision, 'outcome' | 'handoff_reason' | 'summary'>
): string {
  const { outcome, handoff_reason, summary } = decision;
  if (outcome === 'continue') return '';
  const label = getT('Handoff')(NOTE_KEY[outcome]);
  // "Qualified" explains itself; for the others the reason comes first.
  const reason =
    outcome === 'qualified' ? '' : handoff_reason.replace(/[.\s]+$/, '');
  return [reason ? `${label}: ${reason}.` : `${label}.`, summary]
    .filter(Boolean)
    .join(' ');
}

export async function applyLeadOutcome(
  db: SupabaseClient,
  lead: FinishedLead
): Promise<void> {
  const userId = await resolveAuditUserId(db, lead.accountId);
  // Deal first: the tag may start automations that expect to find it. One
  // failing does not cost the other.
  let failure: unknown = null;
  for (const step of [recordDeal, tagContact]) {
    try {
      await step(db, lead, userId);
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
}

interface Stage {
  id: string;
  pipeline_id: string;
  position: number;
}

async function loadStage(
  db: SupabaseClient,
  stageId: string
): Promise<Stage | null> {
  const { data, error } = await db
    .from('pipeline_stages')
    .select('id, pipeline_id, position')
    .eq('id', stageId)
    .maybeSingle();
  if (error) throw error;
  return data as Stage | null;
}

async function qualifiedStage(
  db: SupabaseClient,
  accountId: string
): Promise<Stage | null> {
  const { data, error } = await db
    .from('ai_configs')
    .select('qualified_stage_id')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  return data?.qualified_stage_id
    ? loadStage(db, data.qualified_stage_id)
    : null;
}

/**
 * A qualified lead's open deal moves forward to the configured stage, or is
 * created there. Any other outcome only leaves the summary on a deal that
 * already exists: closing it stays a person's call.
 */
async function recordDeal(
  db: SupabaseClient,
  lead: FinishedLead,
  userId: string
): Promise<void> {
  const { accountId, contactId, conversationId, outcome } = lead;
  const { data: state, error: stateErr } = await db
    .from('ai_lead_states')
    .select('profile, summary')
    .eq('conversation_id', conversationId)
    .maybeSingle();
  if (stateErr) throw stateErr;
  const profile = (state?.profile ?? {}) as LeadProfile;
  const summary = state?.summary as string | null | undefined;
  const target =
    outcome === 'qualified' ? await qualifiedStage(db, accountId) : null;

  let openDeals = db
    .from('deals')
    .select('id, stage_id, notes, value')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'open');
  if (target) openDeals = openDeals.eq('pipeline_id', target.pipeline_id);
  const { data: deal, error: dealErr } = await openDeals
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (dealErr) throw dealErr;

  if (deal) {
    const current = target ? await loadStage(db, deal.stage_id) : null;
    const { error } = await db
      .from('deals')
      .update({
        notes:
          !summary || deal.notes?.includes(summary)
            ? deal.notes
            : [deal.notes, summary].filter(Boolean).join('\n\n'),
        value: Number(deal.value) || profile.budget_amount || 0,
        ...(target &&
          current &&
          current.position < target.position && { stage_id: target.id }),
        updated_at: new Date().toISOString(),
      })
      .eq('id', deal.id);
    if (error) throw error;
    return;
  }
  if (!target) return;

  const [contact, account] = await Promise.all([
    db.from('contacts').select('name, phone').eq('id', contactId).maybeSingle(),
    db
      .from('accounts')
      .select('default_currency')
      .eq('id', accountId)
      .maybeSingle(),
  ]);
  if (contact.error) throw contact.error;
  if (account.error) throw account.error;
  const who = profile.name || contact.data?.name || contact.data?.phone;
  const what = profile.recommended_service || profile.need;
  const { error } = await db.from('deals').insert({
    account_id: accountId,
    user_id: userId,
    pipeline_id: target.pipeline_id,
    stage_id: target.id,
    contact_id: contactId,
    title: [who, what].filter(Boolean).join(' · ').slice(0, 200) || 'Lead',
    value: profile.budget_amount ?? 0,
    currency: account.data?.default_currency ?? 'USD',
    notes: summary ?? null,
    status: 'open',
  });
  if (error) throw error;
}

/** Keep exactly one outcome tag; adding it starts `tag_added` automations. */
async function tagContact(
  db: SupabaseClient,
  lead: FinishedLead,
  userId: string
): Promise<void> {
  const { accountId, contactId, outcome } = lead;
  const wanted = OUTCOME_TAG[outcome];
  const stale = await resolveImportTagIds(db, {
    accountId,
    userId,
    tagNames: Object.values(OUTCOME_TAG).filter((name) => name !== wanted),
    canCreateTags: false,
  });
  for (const tagId of stale.tagIdByKey.values()) {
    await removeContactTag(db, { accountId, contactId, tagId });
  }
  const { tagIdByKey } = await resolveImportTagIds(db, {
    accountId,
    userId,
    tagNames: [wanted],
    canCreateTags: true,
  });
  const tagId = tagIdByKey.get(wanted);
  if (!tagId) throw new Error(`outcome tag could not be resolved: ${wanted}`);
  await addContactTagAndDispatch({ db, accountId, contactId, tagId });
}
