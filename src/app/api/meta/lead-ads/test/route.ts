import { NextResponse } from 'next/server';

import { LEAD_ADS_TABLE } from '@/lib/meta-lead-ads/config';
import { withAdminLeadAdsConfig } from '@/lib/meta-lead-ads/api';
import { fetchLeadAdsPage, subscribePageToLeadgen } from '@/lib/meta-lead-ads/graph';

// POST /api/meta/lead-ads/test — admin only. Reads the saved Page from
// Graph (GET /{page_id}?fields=id,name) with the stored page token and
// records the Page name as display metadata, then subscribes the Page to
// the app's `leadgen` webhook field so Meta starts delivering its leads.

export async function POST() {
  return withAdminLeadAdsConfig(async (config, ctx) => {
    const page = await fetchLeadAdsPage(config.pageId, config.pageAccessToken);
    const { error } = await ctx.supabase
      .from(LEAD_ADS_TABLE)
      .update({ page_name: page.name, updated_at: new Date().toISOString() })
      .eq('account_id', ctx.accountId);
    if (error) console.error('[api/meta/lead-ads/test] page name not stored');
    await subscribePageToLeadgen(config.pageId, config.pageAccessToken);
    return NextResponse.json({ ok: true, page, subscribed: true });
  });
}
