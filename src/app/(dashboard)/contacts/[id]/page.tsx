import { redirect } from 'next/navigation';

import { isUuid } from '@/lib/api/v1/pagination';

// `/contacts/<id>` (linked from Lead Ads → Received leads) opens the
// existing contact detail sheet on the contacts page via `?contact=<id>`,
// with `?tab=` on one of its tabs. Malformed ids fall back to the plain
// list. Data access stays in the contacts page, so RLS and its loaders are
// unchanged.
export default async function ContactRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ tab?: string | string[] }>;
}) {
  const { id } = await params;
  if (!isUuid(id)) redirect('/contacts');
  const query = new URLSearchParams({ contact: id });
  const tab = (await searchParams)?.tab;
  if (typeof tab === 'string') query.set('tab', tab);
  redirect(`/contacts?${query}`);
}
