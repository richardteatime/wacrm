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
const DEAL_COLUMNS = 'id, title, status, lead_intake_id, contact_id';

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
  lead_intake_id: string | null;
  contact_id: string | null;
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

    // The deal a lead opened, or else the open one of the same person: a form
    // of the website, or a booked call, joins the deal the ad had opened.
    const own = new Map<string | null, DealRow>();
    const open = new Map<string | null, DealRow>();
    if (intakes.length > 0) {
      const deals = () =>
        supabase.from('deals').select(DEAL_COLUMNS).eq('account_id', accountId);
      const contacts = [...new Set(intakes.flatMap((i) => i.contact_id ?? []))];
      const [byLead, byContact] = await Promise.all([
        deals().in('lead_intake_id', intakes.map((i) => i.id)),
        deals().eq('status', 'open').in('contact_id', contacts).order('created_at'),
      ]);
      if (byLead.error || byContact.error) return loadFailed();
      for (const deal of (byLead.data ?? []) as DealRow[]) own.set(deal.lead_intake_id, deal);
      for (const deal of (byContact.data ?? []) as DealRow[]) open.set(deal.contact_id, deal);
    }

    const submissions: LeadAdsSubmission[] = intakes.map((i) => {
      const deal = own.get(i.id) ?? open.get(i.contact_id);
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
