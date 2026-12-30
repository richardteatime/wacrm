import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveAuditUserId } from '@/lib/api/v1/contacts';
import { isUuid } from '@/lib/api/v1/pagination';
import { isUniqueViolation } from '@/lib/contacts/dedupe';

// Automatic pipeline deal for ingested leads (migration test, T5 slice 1).
//
// Optional: with LEAD_PIPELINE_ID and LEAD_PIPELINE_STAGE_NEW_ID both
// absent, intake keeps the T4 behavior and creates no deal. With either
// present, both must be UUIDs or the intake fails closed.
//
// Policy: one deal per recorded intake that has a contact. A new lead id
// for an existing phone is a new intake and gets its own deal on the
// same contact; an email-only intake has no contact and no deal.
// Idempotency is the database's partial UNIQUE (deals.lead_intake_id)
// from migration 072, so concurrent retries converge on one deal.

export const LEAD_DEAL_CURRENCY = 'EUR';

export interface LeadPipelineConfig {
  pipelineId: string;
  stageId: string;
}

export type LeadPipelineSetting =
  | { ok: true; pipeline: LeadPipelineConfig | null }
  | { ok: false };

export function readLeadPipelineConfig(
  env: Record<string, string | undefined>
): LeadPipelineSetting {
  const pipelineId = (env.LEAD_PIPELINE_ID ?? '').trim();
  const stageId = (env.LEAD_PIPELINE_STAGE_NEW_ID ?? '').trim();
  if (!pipelineId && !stageId) return { ok: true, pipeline: null };
  if (!isUuid(pipelineId) || !isUuid(stageId)) return { ok: false };
  return { ok: true, pipeline: { pipelineId, stageId } };
}

export interface LeadAccount {
  accountId: string;
  pipeline: LeadPipelineConfig | null;
}

/** The account the leads go to and its pipeline. Null (fail closed) when either is set wrong. */
export function readLeadAccount(env: Record<string, string | undefined>): LeadAccount | null {
  const accountId = (env.LEAD_INTAKE_ACCOUNT_ID ?? '').trim();
  const setting = readLeadPipelineConfig(env);
  if (!isUuid(accountId) || !setting.ok) return null;
  return { accountId, pipeline: setting.pipeline };
}

/**
 * The stage new leads go to: the configured one or, once somebody has
 * deleted that column, the first one left. Throws unless the configured
 * pipeline is in `accountId` and has a stage. Run before any intake write
 * so a misconfigured pipeline records nothing; the 068 trigger enforces
 * the same rule.
 */
export async function findLeadStage(
  db: SupabaseClient,
  accountId: string,
  pipeline: LeadPipelineConfig
): Promise<string> {
  const { data: pl, error: plError } = await db
    .from('pipelines')
    .select('id')
    .eq('id', pipeline.pipelineId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (plError) throw new Error(`lead pipeline lookup failed: ${plError.message}`);
  const { data: stages, error: stagesError } = await db
    .from('pipeline_stages')
    .select('id')
    .eq('pipeline_id', pipeline.pipelineId)
    .order('position');
  if (stagesError) throw new Error(`lead pipeline stage lookup failed: ${stagesError.message}`);
  const ids = ((stages as { id: string }[] | null) ?? []).map((stage) => stage.id);
  const stageId = ids.includes(pipeline.stageId) ? pipeline.stageId : ids[0];
  if (!pl || !stageId) throw new Error('lead pipeline is not in the intake account');
  return stageId;
}

const MAX_DEAL_VALUE = 9_999_999_999.99; // NUMERIC(12,2)

/**
 * Deal value from a synthetic `budget` answer: a plain amount such as
 * `1500`, `1250,50` or `€ 800`. Ranges, words, and thousands separators
 * are ambiguous and give 0 (unknown).
 */
export function leadBudgetValue(answers: Record<string, unknown> | null | undefined): number {
  const raw = answers?.budget;
  if (typeof raw !== 'string') return 0;
  const compact = raw
    .trim()
    .replace(/^(?:€|eur)\s*/i, '')
    .replace(/\s*(?:€|eur)$/i, '');
  if (!/^\d{1,10}(?:[.,]\d{1,2})?$/.test(compact)) return 0;
  const value = Number(compact.replace(',', '.'));
  return Number.isFinite(value) && value <= MAX_DEAL_VALUE ? value : 0;
}

export interface LeadDealSource {
  id: string;
  contact_id: string | null;
  segment: string;
  name: string | null;
  phone: string | null;
  answers: Record<string, unknown> | null;
}

/** Deterministic, from stored intake fields only (stable on retries). */
export function leadDealTitle(intake: LeadDealSource): string {
  const who = intake.name?.trim() || (intake.phone ? `+${intake.phone}` : 'senza nome');
  return `Lead ${intake.segment} · ${who}`.slice(0, 200);
}

async function findLeadDeal(
  db: SupabaseClient,
  accountId: string,
  intakeId: string
): Promise<string | null> {
  const { data, error } = await db
    .from('deals')
    .select('id')
    .eq('account_id', accountId)
    .eq('lead_intake_id', intakeId)
    .maybeSingle();
  if (error) throw new Error(`lead deal lookup failed: ${error.message}`);
  return (data as { id: string } | null)?.id ?? null;
}

export interface OpenDeal {
  id: string;
  created_at: string;
}

/** The deal somebody is already working on for this contact, the newest one. */
export async function findOpenDeal(
  db: SupabaseClient,
  accountId: string,
  pipeline: LeadPipelineConfig,
  contactId: string
): Promise<OpenDeal | null> {
  const { data, error } = await db
    .from('deals')
    .select('id, created_at')
    .eq('account_id', accountId)
    .eq('pipeline_id', pipeline.pipelineId)
    .eq('contact_id', contactId)
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`open deal lookup failed: ${error.message}`);
  return data as OpenDeal | null;
}

/**
 * Ensure the single deal for a recorded intake exists; returns its id,
 * or null when the intake has no contact. Safe to repeat and to race:
 * a losing concurrent insert resolves to the winner's deal.
 */
export async function ensureLeadDeal(
  db: SupabaseClient,
  accountId: string,
  pipeline: LeadPipelineConfig,
  intake: LeadDealSource
): Promise<string | null> {
  if (!intake.contact_id) return null;
  const existing = await findLeadDeal(db, accountId, intake.id);
  if (existing) return existing;

  const auditUserId = await resolveAuditUserId(db, accountId);
  const stageId = await findLeadStage(db, accountId, pipeline);
  const { data, error } = await db
    .from('deals')
    .insert({
      account_id: accountId,
      user_id: auditUserId,
      pipeline_id: pipeline.pipelineId,
      stage_id: stageId,
      contact_id: intake.contact_id,
      lead_intake_id: intake.id,
      title: leadDealTitle(intake),
      value: leadBudgetValue(intake.answers),
      currency: LEAD_DEAL_CURRENCY,
      status: 'open',
    })
    .select('id')
    .single();

  if (error || !data) {
    if (isUniqueViolation(error)) {
      const raced = await findLeadDeal(db, accountId, intake.id);
      if (raced) return raced;
    }
    throw new Error(`lead deal insert failed: ${error?.message ?? 'no row'}`);
  }
  return (data as { id: string }).id;
}
