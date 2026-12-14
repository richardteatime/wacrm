import type { SupabaseClient } from '@supabase/supabase-js';

import { findOrCreateContact, resolveAuditUserId } from '@/lib/api/v1/contacts';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import { resolveImportTagIds } from '@/lib/contacts/resolve-import-tags';
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write';

import type { NormalizedLead } from './intake';
import { routeLead } from './routing';

const INTAKE_SELECT = 'id, contact_id, segment, tags';

interface IntakeRow {
  id: string;
  contact_id: string | null;
  segment: string;
  tags: string[];
}

export interface IngestResult {
  duplicate: boolean;
  intakeId: string;
  contactId: string | null;
  segment: string;
  tags: string[];
}

function toResult(row: IntakeRow, duplicate: boolean): IngestResult {
  return {
    duplicate,
    intakeId: row.id,
    contactId: row.contact_id ?? null,
    segment: row.segment,
    tags: row.tags ?? [],
  };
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
  return existing ? toResult(existing, true) : null;
}

/**
 * Apply routing tags with the shared tag resolver (case-insensitive,
 * created when missing) and the idempotent join writer. Deliberately
 * does NOT dispatch `tag_added` automations: sending is T5 scope.
 */
async function applyTags(
  db: SupabaseClient,
  accountId: string,
  auditUserId: string,
  contactId: string,
  tagNames: string[]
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
    await addContactTagIfAbsent(db, { accountId, contactId, tagId });
  }
}

/**
 * Record one Meta lead for `accountId`.
 *
 * Idempotency: the intake row is written LAST and is unique on
 * (account_id, external_id) in the database. A retry of an already
 * recorded lead returns the stored result before any write. A retry
 * after a partial failure re-runs only idempotent steps (contact
 * find-or-create, tag joins). A concurrent duplicate that loses the
 * insert race resolves to the winner's row via the unique violation.
 */
export async function ingestLead(
  db: SupabaseClient,
  accountId: string,
  lead: NormalizedLead
): Promise<IngestResult> {
  const existing = await findIntake(db, accountId, lead.externalId);
  if (existing) return toResult(existing, true);

  const route = routeLead(lead.attribution.form_id, lead.answers);

  let contactId: string | null = null;
  if (lead.phone) {
    const auditUserId = await resolveAuditUserId(db, accountId);
    const contact = await findOrCreateContact(db, accountId, auditUserId, {
      phone: `+${lead.phone}`,
      name: lead.name,
      email: lead.email,
    });
    contactId = contact.id;
    await applyTags(db, accountId, auditUserId, contactId, route.tags);
  }

  const { data, error } = await db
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

  if (error || !data) {
    if (isUniqueViolation(error)) {
      const raced = await findIntake(db, accountId, lead.externalId);
      if (raced) return toResult(raced, true);
    }
    throw new Error(`lead intake insert failed: ${error?.message ?? 'no row'}`);
  }
  return toResult(data as IntakeRow, false);
}
