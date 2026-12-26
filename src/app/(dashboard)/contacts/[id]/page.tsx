import { redirect } from 'next/navigation';

import { isUuid } from '@/lib/api/v1/pagination';

// `/contacts/<id>` (linked from Lead Ads → Received leads) opens the
// existing contact detail sheet on the contacts page via `?contact=<id>`.
// Malformed ids fall back to the plain list. Data access stays in the
// contacts page, so RLS and its loaders are unchanged.
export default async function ContactRedirectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(isUuid(id) ? `/contacts?contact=${encodeURIComponent(id)}` : '/contacts');
}
