import { LeadAdsView } from "@/components/lead-ads/lead-ads-view";

// Meta Lead Ads connection, forms, and received leads (T4D). Auth is
// enforced by middleware (protectedPaths), the dashboard shell, and the
// API routes this view calls.
export default function LeadAdsPage() {
  return <LeadAdsView />;
}
