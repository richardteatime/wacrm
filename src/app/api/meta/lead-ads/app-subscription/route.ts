import { NextResponse } from 'next/server';

import { withAdminLeadAdsConfig } from '@/lib/meta-lead-ads/api';
import { fetchAppSubscriptions } from '@/lib/meta-lead-ads/graph';

// GET /api/meta/lead-ads/app-subscription — admin-only, read-only safety
// check before Test and activate. Returns sanitized Meta app webhook
// subscriptions (object/callback/active/fields), never app secrets or
// tokens. Activation must not move an existing production callback
// without an explicit human decision.

export async function GET() {
  return withAdminLeadAdsConfig(async (config) => {
    const subscriptions = await fetchAppSubscriptions(config.appId, config.appSecret);
    return NextResponse.json({ ok: true, subscriptions });
  });
}
