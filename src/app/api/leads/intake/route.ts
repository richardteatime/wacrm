// ============================================================
// POST /api/leads/intake — Meta Instant Forms lead intake (via Make).
//
// Single-account migration test endpoint. Auth is a shared secret in
// `X-Lead-Secret` (or `Authorization: Bearer …`), compared in constant
// time against LEAD_INTAKE_SECRET; leads are recorded in the account
// named by LEAD_INTAKE_ACCOUNT_ID. Missing/invalid config fails closed.
//
// Idempotent on the Meta lead id (or a deterministic content hash):
// a new lead returns 201, a retry returns 200 with `duplicate: true`
// and the stored result. Records intake + contact + routing tags. With
// LEAD_PIPELINE_ID + LEAD_PIPELINE_STAGE_NEW_ID configured (both UUIDs,
// else fail closed), it also ensures exactly one deal per intake with a
// contact and returns `deal_id`. A new intake dispatches `tag_added` on
// its `segment:*` tag only, so segment welcome automations can run.
// No WhatsApp API call is made here; sends belong to those automations.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { ingestLead } from '@/lib/leads/ingest';
import {
  MAX_INTAKE_BODY_BYTES,
  checkIntakeSecret,
  normalizeLeadPayload,
  readLeadIntakeConfig,
} from '@/lib/leads/intake';
import { readLeadPipelineConfig } from '@/lib/leads/pipeline';

function fail(error: string, status: number) {
  return Response.json({ ok: false, error }, { status });
}

function presentedSecret(request: Request): string | null {
  const header = request.headers.get('x-lead-secret');
  if (header) return header;
  const auth = request.headers.get('authorization');
  const match = auth?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function POST(request: Request) {
  const config = readLeadIntakeConfig(process.env);
  const pipelineSetting = readLeadPipelineConfig(process.env);
  if (!config || !pipelineSetting.ok) return fail('intake_not_configured', 503);
  const { pipeline } = pipelineSetting;

  if (!checkIntakeSecret(presentedSecret(request), config.secret)) {
    return fail('unauthorized', 401);
  }

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_INTAKE_BODY_BYTES) return fail('payload_too_large', 413);
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_INTAKE_BODY_BYTES) {
    return fail('payload_too_large', 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail('invalid_body', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('invalid_body', 400);
  }

  const lead = normalizeLeadPayload(body as Record<string, unknown>);
  if (!lead.phone && !lead.email) {
    return fail(lead.phoneInvalid ? 'invalid_phone' : 'missing_contact', 422);
  }

  try {
    const result = await ingestLead(supabaseAdmin(), config.accountId, lead, pipeline);
    return Response.json(
      {
        ok: true,
        duplicate: result.duplicate,
        intake_id: result.intakeId,
        contact_id: result.contactId,
        ...(pipeline ? { deal_id: result.dealId ?? null } : {}),
        segment: result.segment,
        tags: result.tags,
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (error) {
    // No payload in the log: it carries personal data. A 5xx lets Make
    // retry; the external id keeps that retry idempotent.
    console.error(
      '[api/leads/intake] ingest failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return fail('server_error', 500);
  }
}
