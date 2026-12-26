import { NextResponse } from 'next/server';

import { isUuid } from '@/lib/api/v1/pagination';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { ingestLead, resumeIngestedLead } from '@/lib/leads/ingest';
import { normalizeLeadPayload } from '@/lib/leads/intake';
import {
  GraphLeadError,
  buildLeadgenPayload,
  type LeadgenEvent,
} from '@/lib/leads/meta-leadgen';
import { readLeadPipelineConfig, type LeadPipelineConfig } from '@/lib/leads/pipeline';
import { leadAdsFailure, withAdminLeadAdsConfig } from '@/lib/meta-lead-ads/api';
import { fetchFormLeads, fetchLeadgenForms } from '@/lib/meta-lead-ads/graph';

// POST /api/meta/lead-ads/backfill — admin only (T4F). Records Meta Lead
// Ads leads submitted while the Page was not subscribed to `leadgen`.
//
// Body: optional JSON `{}` or `{ "form_id": "<numeric id>" }`. Without a
// form id every ACTIVE form of the saved Page is read. Leads come from
// GET /{form_id}/leads (bounded paging, stored page token in the Bearer
// header) and go through the same payload build, normalizer, and T4
// ingest as the webhook, so a rerun or a later webhook delivery is a
// duplicate. Unlike a new lead, a backfilled lead NEVER dispatches its
// segment welcome automation and never sends WhatsApp: its tags are
// linked only. The env pipeline applies only to LEAD_INTAKE_ACCOUNT_ID,
// as in the webhook, compared directly with the stored config's account
// (credentials saved in the UI need no META_* env). A duplicate whose
// intake was recorded `unrouted` is re-routed when its form now has a
// route (tags linked without dispatch; backfill-only). Processing is sequential to bound Graph/DB load.
// A Graph failure answers 502 with a category (withAdminLeadAdsConfig).

const LOG = '[api/meta/lead-ads/backfill]';
const META_ID = /^\d{1,32}$/;

type Outcome = 'ingested' | 'duplicate' | 'rejected' | 'failed';

interface Counts {
  received: number;
  ingested: number;
  duplicates: number;
  rejected: number;
  failed: number;
}

interface FormTarget {
  id: string;
  name: string | null;
}

function emptyCounts(): Counts {
  return { received: 0, ingested: 0, duplicates: 0, rejected: 0, failed: 0 };
}

function addOutcome(counts: Counts, outcome: Outcome) {
  if (outcome === 'ingested') counts.ingested += 1;
  else if (outcome === 'duplicate') counts.duplicates += 1;
  else if (outcome === 'rejected') counts.rejected += 1;
  else counts.failed += 1;
}

/** `{ formId }` (null = all ACTIVE forms), or the 400 error code. */
async function parseBody(
  request: Request
): Promise<{ ok: true; formId: string | null } | { ok: false; error: string }> {
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, error: 'invalid_body' };
  }
  if (!raw.trim()) return { ok: true, formId: null };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid_body' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_body' };
  }
  const formId = (body as Record<string, unknown>).form_id;
  if (formId === undefined) return { ok: true, formId: null };
  if (typeof formId !== 'string' || !META_ID.test(formId)) {
    return { ok: false, error: 'invalid_form_id' };
  }
  return { ok: true, formId };
}

async function backfillLead(
  accountId: string,
  pageId: string,
  form: FormTarget,
  graphLead: Record<string, unknown>,
  pipeline: LeadPipelineConfig | null
): Promise<Outcome> {
  const db = supabaseAdmin();
  const leadgenId = String(graphLead.id);
  try {
    const event: LeadgenEvent = {
      leadgenId,
      pageId,
      formId: form.id,
      adId: null,
      adsetId: null,
      createdTime: null,
    };
    const lead = normalizeLeadPayload(buildLeadgenPayload(event, graphLead));
    if (await resumeIngestedLead(db, accountId, leadgenId, pipeline, { repairUnroutedFrom: lead })) {
      return 'duplicate';
    }

    if (!lead.phone && !lead.email) {
      console.warn(`${LOG} lead skipped: ${lead.phoneInvalid ? 'invalid_phone' : 'missing_contact'}`);
      return 'rejected';
    }

    const result = await ingestLead(db, accountId, lead, pipeline, {
      dispatchSegmentAutomations: false,
    });
    return result.duplicate ? 'duplicate' : 'ingested';
  } catch (error) {
    // Category only: messages could echo lead data or upstream details.
    const kind = error instanceof GraphLeadError ? error.kind : 'ingest_error';
    console.error(`${LOG} lead processing failed: ${kind}`);
    return 'failed';
  }
}

export async function POST(request: Request) {
  return withAdminLeadAdsConfig(async (config) => {
    const parsed = await parseBody(request);
    if (!parsed.ok) return leadAdsFailure(parsed.error, 400);

    const pipelineSetting = readLeadPipelineConfig(process.env);
    if (!pipelineSetting.ok) return leadAdsFailure('pipeline_not_configured', 503);
    // Same rule as the webhook: the env pipeline belongs to the env account.
    // Compared directly: readMetaLeadgenConfig also needs META_* webhook
    // env, absent when the credentials are stored through the UI.
    const envAccountId = (process.env.LEAD_INTAKE_ACCOUNT_ID ?? '').trim();
    const pipeline =
      isUuid(envAccountId) && envAccountId === config.accountId ? pipelineSetting.pipeline : null;

    const forms: FormTarget[] = parsed.formId
      ? [{ id: parsed.formId, name: null }]
      : (await fetchLeadgenForms(config.pageId, config.pageAccessToken))
          .filter((form) => form.status === 'ACTIVE')
          .map((form) => ({ id: form.id, name: form.name }));

    const totals = emptyCounts();
    const perForm: (FormTarget & Counts)[] = [];
    for (const form of forms) {
      const leads = await fetchFormLeads(form.id, config.pageAccessToken);
      const counts = emptyCounts();
      counts.received = leads.length;
      for (const graphLead of leads) {
        addOutcome(counts, await backfillLead(config.accountId, config.pageId, form, graphLead, pipeline));
      }
      perForm.push({ ...form, ...counts });
      for (const key of Object.keys(totals) as (keyof Counts)[]) totals[key] += counts[key];
    }

    return NextResponse.json({ ok: true, forms: perForm, ...totals });
  });
}
