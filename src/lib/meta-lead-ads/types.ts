// Browser-safe shapes for the in-CRM Meta Lead Ads connector (T4D).
// None of these ever carries a secret.

export const LEADGEN_CALLBACK_PATH = '/api/meta/leadgen/webhook';

/** Non-secret configuration metadata returned by the config API. */
export interface PublicLeadAdsConfig {
  app_id: string;
  page_id: string;
  page_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadgenForm {
  id: string;
  name: string;
  status: string | null;
}

/** One received lead as listed on /lead-ads (no answers, no raw payload). */
export interface LeadAdsSubmission {
  id: string;
  submitted_at: string;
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
  deal: { id: string; title: string; status: string } | null;
}

/** Error categories the Lead Ads APIs answer with; the UI translates them. */
export type LeadAdsErrorCode =
  | 'not_configured'
  | 'config_unreadable'
  | 'graph_timeout'
  | 'graph_error'
  | 'graph_invalid'
  | 'load_failed';
