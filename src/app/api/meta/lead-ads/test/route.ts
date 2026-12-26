import { NextResponse } from 'next/server';

import { LEAD_ADS_TABLE } from '@/lib/meta-lead-ads/config';
import { withAdminLeadAdsConfig } from '@/lib/meta-lead-ads/api';
import {
  ensureAppLeadgenSubscription,
  fetchLeadAdsPage,
  subscribePageToLeadgen,
} from '@/lib/meta-lead-ads/graph';
import { LEADGEN_CALLBACK_PATH } from '@/lib/meta-lead-ads/types';

// POST /api/meta/lead-ads/test — admin only. Reads the saved Page from
// Graph (GET /{page_id}?fields=id,name) with the stored page token and
// records the Page name as display metadata, subscribes the Page to the
// app's `leadgen` webhook field, then ensures the app-level webhook
// subscription (object=page, leadgen) points at this deployment's
// callback. NEXT_PUBLIC_SITE_URL wins because request.url can be an
// internal/plain-HTTP address behind Coolify. Meta delivers leads only
// when both subscriptions exist.

export async function POST(request: Request) {
  const publicSiteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  const origin = publicSiteUrl ? new URL(publicSiteUrl).origin : new URL(request.url).origin;
  const callbackUrl = new URL(LEADGEN_CALLBACK_PATH, origin).toString();
  return withAdminLeadAdsConfig(async (config, ctx) => {
    const page = await fetchLeadAdsPage(config.pageId, config.pageAccessToken);
    const { error } = await ctx.supabase
      .from(LEAD_ADS_TABLE)
      .update({ page_name: page.name, updated_at: new Date().toISOString() })
      .eq('account_id', ctx.accountId);
    if (error) console.error('[api/meta/lead-ads/test] page name not stored');
    await subscribePageToLeadgen(config.pageId, config.pageAccessToken);
    await ensureAppLeadgenSubscription(
      config.appId,
      config.appSecret,
      callbackUrl,
      config.verifyToken
    );
    return NextResponse.json({ ok: true, page, subscribed: true, app_webhook: true });
  });
}
