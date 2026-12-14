import { NextResponse } from 'next/server';

import { withAdminLeadAdsConfig } from '@/lib/meta-lead-ads/api';
import { fetchLeadgenForms } from '@/lib/meta-lead-ads/graph';

// GET /api/meta/lead-ads/forms — admin only. Lists the saved Page's
// lead forms from Graph (GET /{page_id}/leadgen_forms) with the stored
// page token.

export async function GET() {
  return withAdminLeadAdsConfig(async (config) => {
    const forms = await fetchLeadgenForms(config.pageId, config.pageAccessToken);
    return NextResponse.json({ ok: true, forms });
  });
}
