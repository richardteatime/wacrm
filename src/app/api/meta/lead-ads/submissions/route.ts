import { NextResponse } from 'next/server';

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import type { LeadAdsSubmission } from '@/lib/meta-lead-ads/types';

// GET /api/meta/lead-ads/submissions — any member. The latest received
// leads from lead_intakes (RLS-scoped to the caller's account) with
// attribution, contact, segment, and the linked pipeline deal. Answers
// and raw payloads are deliberately not selected.

const LIMIT = 100;
const INTAKE_COLUMNS =
  'id, created_at, lead_created_at, form_id, form_name, campaign_id, campaign_name, ad_name, name, phone, email, segment, contact_id';

interface IntakeRow {
  id: string;
  created_at: string;
  lead_created_at: string | null;
  form_id: string | null;
  form_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_name: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  segment: string;
  contact_id: string | null;
}

interface DealRow {
  id: string;
  title: string;
  status: string;
  lead_intake_id: string;
}

function loadFailed() {
  console.error('[api/meta/lead-ads/submissions] load failed');
  return NextResponse.json({ error: 'load_failed' }, { status: 500 });
}

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { data, error } = await supabase
      .from('lead_intakes')
      .select(INTAKE_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(LIMIT);
    if (error) return loadFailed();
    const intakes = (data ?? []) as IntakeRow[];

    const deals = new Map<string, DealRow>();
    if (intakes.length > 0) {
      const { data: dealRows, error: dealError } = await supabase
        .from('deals')
        .select('id, title, status, lead_intake_id')
        .eq('account_id', accountId)
        .in('lead_intake_id', intakes.map((i) => i.id));
      if (dealError) return loadFailed();
      for (const deal of (dealRows ?? []) as DealRow[]) deals.set(deal.lead_intake_id, deal);
    }

    const submissions: LeadAdsSubmission[] = intakes.map((i) => {
      const deal = deals.get(i.id);
      return {
        id: i.id,
        submitted_at: i.lead_created_at ?? i.created_at,
        form_id: i.form_id,
        form_name: i.form_name,
        campaign_id: i.campaign_id,
        campaign_name: i.campaign_name,
        ad_name: i.ad_name,
        name: i.name,
        phone: i.phone,
        email: i.email,
        segment: i.segment,
        contact_id: i.contact_id,
        deal: deal ? { id: deal.id, title: deal.title, status: deal.status } : null,
      };
    });
    return NextResponse.json({ submissions });
  } catch (err) {
    return toErrorResponse(err);
  }
}
