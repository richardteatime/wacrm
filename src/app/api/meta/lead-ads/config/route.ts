import { NextResponse } from 'next/server';

import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { hasMinRole } from '@/lib/auth/roles';
import { isUniqueViolation } from '@/lib/contacts/dedupe';
import {
  LEAD_ADS_TABLE,
  PUBLIC_CONFIG_COLUMNS,
  leadAdsWriteColumns,
  parseLeadAdsSaveInput,
} from '@/lib/meta-lead-ads/config';
import { LEADGEN_CALLBACK_PATH } from '@/lib/meta-lead-ads/types';
import { RATE_LIMITS, checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

// /api/meta/lead-ads/config — the account's Meta Lead Ads connection.
//
// GET   any member: non-secret metadata + the webhook callback path.
// POST  admin only: validate, encrypt secrets, insert or update. Blank
//       secrets on an update keep the stored ones. Responses never carry
//       a secret; writes go through the user's RLS-scoped client.

const LOG = '[api/meta/lead-ads/config]';

export async function GET() {
  try {
    const { supabase, accountId, role } = await getCurrentAccount();
    const { data, error } = await supabase
      .from(LEAD_ADS_TABLE)
      .select(PUBLIC_CONFIG_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error) {
      console.error(`${LOG} load failed`);
      return NextResponse.json({ error: 'load_failed' }, { status: 500 });
    }
    return NextResponse.json({
      config: data ?? null,
      callback_path: LEADGEN_CALLBACK_PATH,
      can_edit: hasMinRole(role, 'admin'),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin');

    const limit = checkRateLimit(`meta-lead-ads-admin:${userId}`, RATE_LIMITS.whatsappAdmin);
    if (!limit.success) return rateLimitResponse(limit);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }

    const { data: existing, error: lookupError } = await supabase
      .from(LEAD_ADS_TABLE)
      .select('page_id')
      .eq('account_id', accountId)
      .maybeSingle();
    if (lookupError) {
      console.error(`${LOG} lookup failed`);
      return NextResponse.json({ error: 'save_failed' }, { status: 500 });
    }

    const parsed = parseLeadAdsSaveInput(body, !existing);
    if (!parsed.ok) {
      return NextResponse.json({ error: 'invalid_field', field: parsed.field }, { status: 400 });
    }
    const columns = leadAdsWriteColumns(parsed.value);

    const { data, error } = existing
      ? await supabase
          .from(LEAD_ADS_TABLE)
          .update({ ...columns, updated_at: new Date().toISOString() })
          .eq('account_id', accountId)
          .select(PUBLIC_CONFIG_COLUMNS)
          .single()
      : await supabase
          .from(LEAD_ADS_TABLE)
          .insert({ account_id: accountId, ...columns })
          .select(PUBLIC_CONFIG_COLUMNS)
          .single();
    if (error || !data) {
      if (isUniqueViolation(error)) {
        return NextResponse.json({ error: 'page_already_connected' }, { status: 409 });
      }
      console.error(`${LOG} save failed`);
      return NextResponse.json({ error: 'save_failed' }, { status: 500 });
    }
    return NextResponse.json({ config: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
