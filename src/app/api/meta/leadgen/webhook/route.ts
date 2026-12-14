// ============================================================
// /api/meta/leadgen/webhook — native Meta Lead Ads webhook (T4B).
//
// GET  Meta hub verification against META_LEAD_VERIFY_TOKEN.
// POST Signed `page` webhook. The raw body (bounded) is HMAC-verified
//      with META_APP_SECRET before parsing. For every `leadgen` change
//      the lead is retrieved once from the Graph API with
//      META_PAGE_ACCESS_TOKEN (Bearer header, bounded timeout), merged
//      with the change metadata, normalized, and recorded through the
//      T4 ingest in the LEAD_INTAKE_ACCOUNT_ID account.
//
// Idempotent on the Meta lead id: an already-recorded lead is counted
// as a duplicate without a Graph call. Any Graph or ingest failure
// returns 503 so Meta retries the delivery; leads already recorded in
// the failed delivery are harmless duplicates on that retry.
// Records intake + contact + routing tags. In pipeline mode
// (LEAD_PIPELINE_ID + LEAD_PIPELINE_STAGE_NEW_ID, both UUIDs, else POST
// fails closed) each recorded phone lead gets exactly one deal; a
// duplicate delivery repairs a missing deal without a Graph call. No
// message, automation, or WhatsApp call. Logs carry error categories only.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { ingestLead, resumeIngestedLead } from '@/lib/leads/ingest';
import { normalizeLeadPayload } from '@/lib/leads/intake';
import {
  GraphLeadError,
  MAX_LEADGEN_WEBHOOK_BYTES,
  buildLeadgenPayload,
  fetchGraphLead,
  parseLeadgenWebhook,
  readMetaLeadgenConfig,
  type LeadgenEvent,
  type MetaLeadgenConfig,
} from '@/lib/leads/meta-leadgen';
import { readLeadPipelineConfig, type LeadPipelineConfig } from '@/lib/leads/pipeline';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature';

const LOG = '[api/meta/leadgen]';
const CHALLENGE_FORMAT = /^[A-Za-z0-9_-]{1,256}$/;

function fail(error: string, status: number, extra: Record<string, number> = {}) {
  return Response.json({ ok: false, error, ...extra }, { status });
}

export async function GET(request: Request) {
  const config = readMetaLeadgenConfig(process.env);
  if (!config) return fail('webhook_not_configured', 503);

  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');
  if (mode !== 'subscribe' || !token || !challenge || !CHALLENGE_FORMAT.test(challenge)) {
    return fail('invalid_verification', 400);
  }
  if (!verifyTokenMatches(config.verifyToken, token)) return fail('forbidden', 403);

  return new Response(challenge, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

type Outcome = 'ingested' | 'duplicate' | 'rejected' | 'failed';

async function processLead(
  config: MetaLeadgenConfig,
  pipeline: LeadPipelineConfig | null,
  event: LeadgenEvent
): Promise<Outcome> {
  const db = supabaseAdmin();
  try {
    if (await resumeIngestedLead(db, config.accountId, event.leadgenId, pipeline)) {
      return 'duplicate';
    }

    const graphLead = await fetchGraphLead(event.leadgenId, config.pageAccessToken);
    const lead = normalizeLeadPayload(buildLeadgenPayload(event, graphLead));
    // Same contact rule as /api/leads/intake. Retrying cannot fix it,
    // so it is acknowledged instead of failing the delivery.
    if (!lead.phone && !lead.email) {
      console.warn(`${LOG} lead skipped: ${lead.phoneInvalid ? 'invalid_phone' : 'missing_contact'}`);
      return 'rejected';
    }

    const result = await ingestLead(db, config.accountId, lead, pipeline);
    return result.duplicate ? 'duplicate' : 'ingested';
  } catch (error) {
    // Category only: messages could echo lead data or upstream details.
    const kind = error instanceof GraphLeadError ? error.kind : 'ingest_error';
    console.error(`${LOG} lead processing failed: ${kind}`);
    return 'failed';
  }
}

export async function POST(request: Request) {
  const config = readMetaLeadgenConfig(process.env);
  const pipelineSetting = readLeadPipelineConfig(process.env);
  if (!config || !pipelineSetting.ok) return fail('webhook_not_configured', 503);
  const { pipeline } = pipelineSetting;

  const rawBody = await readCappedBody(request, MAX_LEADGEN_WEBHOOK_BYTES);
  if (rawBody === null) return fail('payload_too_large', 413);

  if (!verifyMetaWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'))) {
    console.warn(`${LOG} rejected request with invalid signature`);
    return fail('invalid_signature', 401);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return fail('invalid_body', 400);
  }
  const parsed = parseLeadgenWebhook(body);
  if (!parsed) return fail('invalid_body', 400);

  const counts = { ingested: 0, duplicates: 0, rejected: 0, failed: 0 };
  // Sequential on purpose: deliveries are small, and it keeps Graph and
  // database load bounded per request.
  for (const event of parsed.events) {
    const outcome = await processLead(config, pipeline, event);
    if (outcome === 'ingested') counts.ingested += 1;
    else if (outcome === 'duplicate') counts.duplicates += 1;
    else if (outcome === 'rejected') counts.rejected += 1;
    else counts.failed += 1;
  }

  const summary = {
    received: parsed.events.length,
    ingested: counts.ingested,
    duplicates: counts.duplicates,
    rejected: counts.rejected,
  };
  if (counts.failed > 0) {
    return fail('retry_later', 503, { ...summary, failed: counts.failed, ignored: parsed.ignored });
  }
  return Response.json({ ok: true, ...summary, ignored: parsed.ignored }, { status: 200 });
}
