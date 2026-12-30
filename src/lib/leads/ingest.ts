import type { SupabaseClient } from '@supabase/supabase-js';

import { findOrCreateContact, resolveAuditUserId } from '@/lib/api/v1/contacts';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { resolveImportTagIds } from '@/lib/contacts/resolve-import-tags';
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events';
import { addContactTagIfAbsent, removeContactTag } from '@/lib/contacts/tag-write';
import { notifyLeadReceived } from '@/lib/notifications/lead-received';

import type { NormalizedLead } from './intake';
import { ensureLeadDeal, findLeadStage, findOpenDeal, type LeadPipelineConfig } from './pipeline';
import { UNROUTED_SEGMENT, routeLead, type LeadRoute } from './routing';

const INTAKE_SELECT = 'id, contact_id, segment, tags, name, phone, answers';
const DAY_MS = 86_400_000;

interface IntakeRow {
  id: string;
  contact_id: string | null;
  segment: string;
  tags: string[];
  name: string | null;
  phone: string | null;
  answers: Record<string, unknown> | null;
}

export interface IngestOptions {
  /**
   * Dispatch `tag_added` when a `segment:*` tag is newly linked (starts
   * the segment welcome automation). Default true. A backfill of past
   * leads passes false: the tag is linked, no automation starts.
   */
  dispatchSegmentAutomations?: boolean;
  /**
   * For the doors people go through one after the other: an ad, then the
   * website, then the calendar. While a deal of theirs is open they are the
   * same lead, so what they say is recorded and nothing else is repeated: no
   * second deal, segment or welcome, and no alert on the same day.
   */
  joinOpenDeal?: boolean;
  /** Who it is, when the caller knows them by more than the number. */
  contactId?: string | null;
  /** Alert owners and admins. Default true. */
  notify?: boolean;
}

export interface IngestResult {
  duplicate: boolean;
  intakeId: string;
  contactId: string | null;
  segment: string;
  tags: string[];
  /** Pipeline mode only: the intake's deal id, or null without a contact. */
  dealId?: string | null;
}

async function toResult(
  db: SupabaseClient,
  accountId: string,
  row: IntakeRow,
  duplicate: boolean,
  pipeline: LeadPipelineConfig | null,
  joinOpenDeal = false
): Promise<IngestResult> {
  const result: IngestResult = {
    duplicate,
    intakeId: row.id,
    contactId: row.contact_id ?? null,
    segment: row.segment,
    tags: row.tags ?? [],
  };
  // Also on duplicates: repairs an intake whose deal write failed earlier.
  if (pipeline) {
    const open =
      joinOpenDeal && row.contact_id
        ? await findOpenDeal(db, accountId, pipeline, row.contact_id)
        : null;
    result.dealId = open?.id ?? (await ensureLeadDeal(db, accountId, pipeline, row));
  }
  return result;
}

async function findIntake(
  db: SupabaseClient,
  accountId: string,
  externalId: string
): Promise<IntakeRow | null> {
  const { data, error } = await db
    .from('lead_intakes')
    .select(INTAKE_SELECT)
    .eq('account_id', accountId)
    .eq('external_id', externalId)
    .maybeSingle();
  if (error) throw new Error(`lead intake lookup failed: ${error.message}`);
  return (data as IntakeRow | null) ?? null;
}

/**
 * The stored result for an already-recorded lead, or null. Lets a caller
 * skip upstream work (e.g. a Graph retrieval) on a retry; `ingestLead`
 * stays the authority for idempotency.
 */
export async function findIngestedLead(
  db: SupabaseClient,
  accountId: string,
  externalId: string
): Promise<IngestResult | null> {
  const existing = await findIntake(db, accountId, externalId);
  return existing ? toResult(db, accountId, existing, true, null) : null;
}

export interface ResumeOptions {
  /**
   * Backfill only: the freshly normalized lead. When the stored intake is
   * `unrouted` and this lead now routes to a real segment, the intake is
   * re-routed (see `repairUnroutedIntake`). Never dispatches automations.
   */
  repairUnroutedFrom?: NormalizedLead;
}

/**
 * Like `findIngestedLead`, and in pipeline mode also ensures the
 * recorded lead's single deal exists (self-healing a failed deal write).
 */
export async function resumeIngestedLead(
  db: SupabaseClient,
  accountId: string,
  externalId: string,
  pipeline: LeadPipelineConfig | null,
  options: ResumeOptions = {}
): Promise<IngestResult | null> {
  let existing = await findIntake(db, accountId, externalId);
  if (!existing) return null;
  if (options.repairUnroutedFrom) {
    existing = await repairUnroutedIntake(db, accountId, existing, options.repairUnroutedFrom);
  }
  return toResult(db, accountId, existing, true, pipeline);
}

/**
 * Re-route an intake recorded as `unrouted` (e.g. before its form had a
 * route). A no-op without a write unless the stored segment is
 * `unrouted` AND the current route is a real segment, so an already
 * routed intake is never rewritten and a repeat run writes nothing.
 *
 * Order keeps a partial failure retryable: link the new form/segment
 * tags (no `tag_added` dispatch), drop the stale `segment:unrouted` link
 * unless another of the contact's intakes is still unrouted, then update
 * the intake last (guarded on it still being unrouted).
 */
async function repairUnroutedIntake(
  db: SupabaseClient,
  accountId: string,
  row: IntakeRow,
  lead: NormalizedLead
): Promise<IntakeRow> {
  if (row.segment !== UNROUTED_SEGMENT) return row;
  const route = routeLead(lead.attribution.form_id, lead.answers);
  if (route.segment === UNROUTED_SEGMENT) return row;

  if (row.contact_id) {
    const auditUserId = await resolveAuditUserId(db, accountId);
    await applyTags(db, accountId, auditUserId, row.contact_id, route.tags, false);
    await removeStaleUnroutedTag(db, accountId, auditUserId, row.contact_id, row.id);
  }

  const { data, error } = await db
    .from('lead_intakes')
    .update({ segment: route.segment, tags: route.tags })
    .eq('id', row.id)
    .eq('account_id', accountId)
    .eq('segment', UNROUTED_SEGMENT)
    .select(INTAKE_SELECT)
    .maybeSingle();
  if (error) throw new Error(`lead intake re-route failed: ${error.message}`);
  // Null: a concurrent run already re-routed it; use the stored row.
  return (data as IntakeRow | null) ?? (await findIntakeById(db, accountId, row.id)) ?? row;
}

async function findIntakeById(
  db: SupabaseClient,
  accountId: string,
  id: string
): Promise<IntakeRow | null> {
  const { data, error } = await db
    .from('lead_intakes')
    .select(INTAKE_SELECT)
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`lead intake lookup failed: ${error.message}`);
  return (data as IntakeRow | null) ?? null;
}

async function removeStaleUnroutedTag(
  db: SupabaseClient,
  accountId: string,
  auditUserId: string,
  contactId: string,
  repairedIntakeId: string
): Promise<void> {
  const { data, error } = await db
    .from('lead_intakes')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('segment', UNROUTED_SEGMENT);
  if (error) throw new Error(`lead intake lookup failed: ${error.message}`);
  const stillUnrouted = ((data as { id: string }[] | null) ?? []).some(
    (i) => i.id !== repairedIntakeId
  );
  if (stillUnrouted) return;

  const unroutedTag = `segment:${UNROUTED_SEGMENT}`;
  const { tagIdByKey } = await resolveImportTagIds(db, {
    accountId,
    userId: auditUserId,
    tagNames: [unroutedTag],
    canCreateTags: false,
  });
  const tagId = tagIdByKey.get(unroutedTag);
  if (tagId) await removeContactTag(db, { accountId, contactId, tagId });
}

/**
 * Apply routing tags with the shared tag resolver (case-insensitive,
 * created when missing). Only the `segment:*` tag dispatches `tag_added`,
 * so a welcome automation fires exactly once per contact+segment, on the
 * first intake that attaches it. `form:*` tags never start automations,
 * and no automation fires for a segment with no welcome automation
 * configured (e.g. sito). With `dispatchSegment` false the segment tag
 * is linked without dispatch, like a `form:*` tag.
 */
async function applyTags(
  db: SupabaseClient,
  accountId: string,
  auditUserId: string,
  contactId: string,
  tagNames: string[],
  dispatchSegment: boolean
): Promise<void> {
  const { tagIdByKey } = await resolveImportTagIds(db, {
    accountId,
    userId: auditUserId,
    tagNames,
    canCreateTags: true,
  });
  for (const name of tagNames) {
    const tagId = tagIdByKey.get(name.trim().toLowerCase());
    if (!tagId) throw new Error(`lead intake tag could not be resolved: ${name}`);
    if (dispatchSegment && name.trim().toLowerCase().startsWith('segment:')) {
      await addContactTagAndDispatch({ db, accountId, contactId, tagId });
    } else {
      await addContactTagIfAbsent(db, { accountId, contactId, tagId });
    }
  }
}

function insertIntake(
  db: SupabaseClient,
  accountId: string,
  contactId: string | null,
  lead: NormalizedLead,
  route: LeadRoute
) {
  return db
    .from('lead_intakes')
    .insert({
      account_id: accountId,
      contact_id: contactId,
      external_id: lead.externalId,
      external_id_kind: lead.externalIdKind,
      ...lead.attribution,
      segment: route.segment,
      tags: route.tags,
      name: lead.name,
      phone: lead.phone,
      email: lead.email,
      answers: lead.answers,
      raw_payload: lead.rawPayload,
      lead_created_at: lead.leadCreatedAt,
    })
    .select(INTAKE_SELECT)
    .single();
}

/**
 * What a contact told us somewhere else, kept on their card and nothing more:
 * no deal, tag, automation or alert. Told twice, it is kept once.
 */
export async function recordAnswers(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  lead: NormalizedLead
): Promise<void> {
  const { segment } = routeLead(lead.attribution.form_id, lead.answers);
  const { error } = await insertIntake(db, accountId, contactId, lead, { segment, tags: [] });
  if (error && !isUniqueViolation(error)) {
    throw new Error(`lead intake insert failed: ${error.message}`);
  }
}

/**
 * Record one lead for `accountId`.
 *
 * Idempotency: the intake row is written LAST and is unique on
 * (account_id, external_id) in the database. A retry of an already
 * recorded lead returns the stored result before any write. A retry
 * after a partial failure re-runs only idempotent steps (contact
 * find-or-create, tag joins). A concurrent duplicate that loses the
 * insert race resolves to the winner's row via the unique violation.
 *
 * Pipeline mode (`pipeline` set): the configured stage is checked before
 * any write, and after the intake exists — new, raced, or duplicate —
 * its single deal is ensured (see ./pipeline). A failure after the
 * intake insert is repaired by the caller's retry.
 *
 * `options.dispatchSegmentAutomations` (default true) controls whether a
 * newly linked `segment:*` tag starts its welcome automation.
 * The other options are for who may be here already (`joinOpenDeal`,
 * `contactId`) and for callers with an alert of their own (`notify`).
 *
 * Only the call that wins the intake insert notifies the account's
 * owners/admins in-app (`lead_received`), before the deal step so a later
 * deal failure keeps the alert; duplicates and lost races never notify.
 * The notification is best effort and runs in backfill mode too: it is
 * not an automation.
 */
export async function ingestLead(
  db: SupabaseClient,
  accountId: string,
  lead: NormalizedLead,
  pipeline: LeadPipelineConfig | null = null,
  options: IngestOptions = {}
): Promise<IngestResult> {
  const dispatchSegment = options.dispatchSegmentAutomations ?? true;
  const join = options.joinOpenDeal ?? false;
  const existing = await findIntake(db, accountId, lead.externalId);
  if (existing) return toResult(db, accountId, existing, true, pipeline, join);

  if (pipeline) await findLeadStage(db, accountId, pipeline);

  const route = routeLead(lead.attribution.form_id, lead.answers);
  let tags = route.tags;
  let notify = options.notify ?? true;

  let contactId = options.contactId ?? null;
  if (contactId || lead.phone) {
    const auditUserId = await resolveAuditUserId(db, accountId);
    contactId ??= (
      await findOrCreateContact(db, accountId, auditUserId, {
        phone: `+${lead.phone}`,
        name: lead.name,
        email: lead.email,
      })
    ).id;
    const open = join && pipeline ? await findOpenDeal(db, accountId, pipeline, contactId) : null;
    if (open) {
      tags = tags.filter((tag) => !tag.startsWith('segment:'));
      notify &&= Date.now() - Date.parse(open.created_at) > DAY_MS;
    }
    await applyTags(db, accountId, auditUserId, contactId, tags, dispatchSegment);
  }

  const { segment } = route;
  const { data, error } = await insertIntake(db, accountId, contactId, lead, { segment, tags });

  if (error || !data) {
    if (isUniqueViolation(error)) {
      const raced = await findIntake(db, accountId, lead.externalId);
      if (raced) return toResult(db, accountId, raced, true, pipeline, join);
    }
    throw new Error(`lead intake insert failed: ${error?.message ?? 'no row'}`);
  }
  const intake = data as IntakeRow;
  if (notify) await notifyLeadReceived(db, accountId, intake);
  return toResult(db, accountId, intake, false, pipeline, join);
}
