import { NextResponse } from 'next/server';

import { type AccountContext, requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { GraphLeadError } from '@/lib/leads/meta-leadgen';

import {
  LeadAdsConfigUnreadableError,
  loadAccountLeadAdsConfig,
  type StoredLeadAdsConfig,
} from './config';

// Shared guard for the admin-only Lead Ads Graph routes (test, forms):
// admin role, then the caller account's decrypted config via the service
// role, then one Graph call. Answers carry error categories only.

const LOG = '[api/meta/lead-ads]';

export function leadAdsFailure(error: string, status: number) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function withAdminLeadAdsConfig(
  run: (config: StoredLeadAdsConfig, ctx: AccountContext) => Promise<Response>
): Promise<Response> {
  let ctx: AccountContext;
  try {
    ctx = await requireRole('admin');
  } catch (err) {
    return toErrorResponse(err);
  }

  let config: StoredLeadAdsConfig | null;
  try {
    config = await loadAccountLeadAdsConfig(supabaseAdmin(), ctx.accountId);
  } catch (err) {
    if (err instanceof LeadAdsConfigUnreadableError) {
      console.error(`${LOG} config_unreadable`);
      return leadAdsFailure('config_unreadable', 500);
    }
    console.error(`${LOG} config lookup failed`);
    return leadAdsFailure('load_failed', 500);
  }
  if (!config) return leadAdsFailure('not_configured', 404);

  try {
    return await run(config, ctx);
  } catch (err) {
    const kind = err instanceof GraphLeadError ? err.kind : 'load_failed';
    console.error(`${LOG} request failed: ${kind}`);
    return leadAdsFailure(kind, err instanceof GraphLeadError ? 502 : 500);
  }
}
