import { supabaseAdmin } from '@/lib/automations/admin-client';
import { findPerson } from '@/lib/contacts/dedupe';
import { ingestLead } from '@/lib/leads/ingest';
import { readLeadAccount } from '@/lib/leads/pipeline';
import {
  MAX_SITE_FORM_BYTES,
  isSiteAllowed,
  parseSiteForm,
} from '@/lib/leads/site-form';
import {
  RATE_LIMITS,
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';

function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get('origin') ?? '';
  return isSiteAllowed(origin, process.env) ? origin : null;
}

function withCors(response: Response, origin: string | null): Response {
  response.headers.set('vary', 'Origin');
  if (origin) {
    response.headers.set('access-control-allow-origin', origin);
    response.headers.set('access-control-allow-methods', 'POST');
    response.headers.set('access-control-allow-headers', 'content-type');
    response.headers.set('access-control-max-age', '86400');
  }
  return response;
}

/** What the browser asks before it sends JSON to another site. */
export function OPTIONS(request: Request) {
  const origin = allowedOrigin(request);
  return withCors(new Response(null, { status: origin ? 204 : 403 }), origin);
}

/**
 * POST /api/leads/site: the form of a website, straight from the visitor's
 * browser. For the sites in LEAD_SITE_ORIGINS only, a few times from one
 * address, and with the consent given. Who came from an ad a moment before is
 * the same lead (see `joinOpenDeal`), even with another number.
 */
export async function POST(request: Request) {
  const origin = allowedOrigin(request);
  const reply = (body: Record<string, unknown>, status: number) =>
    withCors(Response.json(body, { status }), origin);
  const fail = (error: string, status: number) =>
    reply({ ok: false, error }, status);

  if (!origin) return fail('origin_not_allowed', 403);
  const limit = checkRateLimit(
    `site-form:${getClientIp(request)}`,
    RATE_LIMITS.siteForm
  );
  if (!limit.success) return withCors(rateLimitResponse(limit), origin);
  const target = readLeadAccount(process.env);
  if (!target) return fail('site_form_not_configured', 503);

  const raw = await readCappedBody(request, MAX_SITE_FORM_BYTES);
  if (raw === null) return fail('payload_too_large', 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail('invalid_body', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return fail('invalid_body', 400);

  // A field people do not see: who fills it in is a script, and is not told.
  if (body.website) return reply({ ok: true, duplicate: false }, 201);
  if (body.consent !== true) return fail('missing_consent', 422);
  const lead = parseSiteForm(body, origin);
  if (!lead.phone && !lead.email) {
    return fail(lead.phoneInvalid ? 'invalid_phone' : 'missing_contact', 422);
  }

  try {
    const db = supabaseAdmin();
    const contactId = await findPerson(db, target.accountId, {
      phones: lead.phone ? [lead.phone] : [],
      emails: lead.email ? [lead.email] : [],
    });
    const { duplicate } = await ingestLead(
      db,
      target.accountId,
      lead,
      target.pipeline,
      { joinOpenDeal: true, contactId }
    );
    return reply({ ok: true, duplicate }, duplicate ? 200 : 201);
  } catch (error) {
    // Never the payload: it is somebody's personal data.
    console.error(
      '[api/leads/site] ingest failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return fail('server_error', 500);
  }
}
