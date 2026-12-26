// ============================================================
// /api/meta/leadgen/webhook — native Meta Lead Ads webhook (T4B, T4D).
//
// Credentials come from Meta Lead Ads configurations saved in the CRM
// (/lead-ads, table meta_lead_ads_configs, secrets AES-encrypted) and,
// as the original single-account fallback, from env:
// META_LEAD_VERIFY_TOKEN, META_APP_SECRET, META_PAGE_ACCESS_TOKEN and
// LEAD_INTAKE_ACCOUNT_ID.
//
// GET  Meta hub verification: the token may match any stored verify
//      token or the env one. A failed stored lookup falls back to env.
// POST Signed `page` webhook. The raw body (bounded) is HMAC-verified
//      against the stored app secrets and the env ones before parsing.
//      Each `leadgen` change is bound by page_id: a stored Page uses its
//      account and page token and must be signed with its own app
//      secret; any other Page uses the env account/token and must be
//      signed with an env secret. Unbound changes are `rejected`. A
//      stored Page whose secrets cannot be decrypted is never routed
//      to env: its lead fails the delivery (503) until re-saved.
//      The lead is retrieved once from the Graph API (Bearer header,
//      bounded timeout), merged with the change metadata, normalized,
//      and recorded through the T4 ingest. A failed stored lookup fails
//      the delivery (503) so a lead never lands in the wrong account.
//
// Idempotent on the Meta lead id: an already-recorded lead is counted
// as a duplicate without a Graph call. Any Graph or ingest failure
// returns 503 so Meta retries the delivery; leads already recorded in
// the failed delivery are harmless duplicates on that retry.
// Records intake + contact + routing tags. In pipeline mode
// (LEAD_PIPELINE_ID + LEAD_PIPELINE_STAGE_NEW_ID, both UUIDs, else POST
// fails closed) each recorded phone lead of the LEAD_INTAKE_ACCOUNT_ID
// account gets exactly one deal; other accounts get no deal. A duplicate
// delivery repairs a missing deal without a Graph call. New intakes
// dispatch tag_added only for their segment tag; no WhatsApp API call
// is made here. Logs carry error categories only.
// ============================================================

import { isUuid } from '@/lib/api/v1/pagination';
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
} from '@/lib/leads/meta-leadgen';
import { readLeadPipelineConfig, type LeadPipelineConfig } from '@/lib/leads/pipeline';
import {
  findSigningSecret,
  loadStoredLeadAdsConfigs,
  type StoredLeadAdsConfigs,
} from '@/lib/meta-lead-ads/config';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';
import { parseAppSecrets, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature';

const LOG = '[api/meta/leadgen]';
const CHALLENGE_FORMAT = /^[A-Za-z0-9_-]{1,256}$/;

function fail(error: string, status: number, extra: Record<string, number> = {}) {
  return Response.json({ ok: false, error, ...extra }, { status });
}

/** Stored configs, or null when the lookup failed (category logged). */
async function storedConfigs(): Promise<StoredLeadAdsConfigs | null> {
  try {
    return await loadStoredLeadAdsConfigs(supabaseAdmin());
  } catch {
    console.error(`${LOG} stored config lookup failed`);
    return null;
  }
}

export async function GET(request: Request) {
  const env = readMetaLeadgenConfig(process.env);
  const stored = (await storedConfigs())?.configs ?? [];
  const tokens = [...(env ? [env.verifyToken] : []), ...stored.map((c) => c.verifyToken)];
  if (tokens.length === 0) return fail('webhook_not_configured', 503);

  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');
  if (mode !== 'subscribe' || !token || !challenge || !CHALLENGE_FORMAT.test(challenge)) {
    return fail('invalid_verification', 400);
  }
  // Every candidate is compared (constant time each), no early exit.
  let matched = false;
  for (const candidate of tokens) {
    if (verifyTokenMatches(candidate, token)) matched = true;
  }
  if (!matched) return fail('forbidden', 403);

  return new Response(challenge, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

type Outcome = 'ingested' | 'duplicate' | 'rejected' | 'failed';

/** Where one lead goes and how it is read from Graph. */
interface LeadTarget {
  accountId: string;
  pageAccessToken: string;
  /** The env single-account pipeline, only for LEAD_INTAKE_ACCOUNT_ID. */
  pipeline: LeadPipelineConfig | null;
}

async function processLead(target: LeadTarget, event: LeadgenEvent): Promise<Outcome> {
  const db = supabaseAdmin();
  const { accountId, pipeline } = target;
  try {
    if (await resumeIngestedLead(db, accountId, event.leadgenId, pipeline)) {
      return 'duplicate';
    }

    const graphLead = await fetchGraphLead(event.leadgenId, target.pageAccessToken);
    const lead = normalizeLeadPayload(buildLeadgenPayload(event, graphLead));
    // Same contact rule as /api/leads/intake. Retrying cannot fix it,
    // so it is acknowledged instead of failing the delivery.
    if (!lead.phone && !lead.email) {
      console.warn(`${LOG} lead skipped: ${lead.phoneInvalid ? 'invalid_phone' : 'missing_contact'}`);
      return 'rejected';
    }

    const result = await ingestLead(db, accountId, lead, pipeline);
    return result.duplicate ? 'duplicate' : 'ingested';
  } catch (error) {
    // Category only: messages could echo lead data or upstream details.
    const kind = error instanceof GraphLeadError ? error.kind : 'ingest_error';
    console.error(`${LOG} lead processing failed: ${kind}`);
    return 'failed';
  }
}

export async function POST(request: Request) {
  const env = readMetaLeadgenConfig(process.env);
  const pipelineSetting = readLeadPipelineConfig(process.env);
  if (!pipelineSetting.ok) return fail('webhook_not_configured', 503);
  const stored = await storedConfigs();
  // Fail closed: without the stored bindings a stored Page's lead could
  // be routed by the env fallback. Meta retries the delivery.
  if (stored === null) return fail('retry_later', 503);
  const { configs, unreadablePageIds } = stored;
  if (!env && configs.length === 0) return fail('webhook_not_configured', 503);

  const rawBody = await readCappedBody(request, MAX_LEADGEN_WEBHOOK_BYTES);
  if (rawBody === null) return fail('payload_too_large', 413);

  const envSecrets = env ? parseAppSecrets(process.env.META_APP_SECRET) : [];
  const signer = findSigningSecret(rawBody, request.headers.get('x-hub-signature-256'), [
    ...envSecrets,
    ...configs.map((c) => c.appSecret),
  ]);
  if (signer === null) {
    console.warn(`${LOG} rejected request with invalid signature`);
    return fail('invalid_signature', 401);
  }

  // Compare the account id directly: UI-stored Pages still get their
  // pipeline when no META_* env credentials exist and `env` is null.
  const envAccountId = (process.env.LEAD_INTAKE_ACCOUNT_ID ?? '').trim();
  const pipelineFor = (accountId: string) =>
    isUuid(envAccountId) && accountId === envAccountId ? pipelineSetting.pipeline : null;
  // A stored Page needs its own app secret; any other Page the env one.
  // A stored Page whose secrets cannot be decrypted stays bound to its
  // account: it fails (Meta retries) and never falls back to env.
  const targetFor = (event: LeadgenEvent): LeadTarget | 'rejected' | 'failed' => {
    if (event.pageId && unreadablePageIds.includes(event.pageId)) {
      console.error(`${LOG} lead deferred: config_unreadable`);
      return 'failed';
    }
    const bound = configs.find((c) => c.pageId === event.pageId);
    if (bound) {
      if (bound.appSecret !== signer) return 'rejected';
      return {
        accountId: bound.accountId,
        pageAccessToken: bound.pageAccessToken,
        pipeline: pipelineFor(bound.accountId),
      };
    }
    if (!env || !envSecrets.includes(signer)) return 'rejected';
    return {
      accountId: env.accountId,
      pageAccessToken: env.pageAccessToken,
      pipeline: pipelineSetting.pipeline,
    };
  };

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
    const target = targetFor(event);
    if (target === 'rejected') console.warn(`${LOG} lead skipped: unbound_page`);
    const outcome = typeof target === 'string' ? target : await processLead(target, event);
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
