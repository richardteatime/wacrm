import { GraphLeadError, graphGetJson, graphPostJson } from '@/lib/leads/meta-leadgen';

import type { LeadgenForm } from './types';

// Graph reads for the Lead Ads connection test and forms list. Both use
// the shared bounded, Bearer-authenticated GET; errors are categories.

/** Graph caps one page of forms; more than this is not needed in the UI. */
const FORMS_LIMIT = '100';

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null;
}

/** `GET /{page_id}?fields=id,name`; the answer must be that page. */
export async function fetchLeadAdsPage(
  pageId: string,
  accessToken: string
): Promise<{ id: string; name: string | null }> {
  const data = await graphGetJson(encodeURIComponent(pageId), { fields: 'id,name' }, accessToken);
  if (String(data.id ?? '') !== pageId) throw new GraphLeadError('graph_invalid');
  return { id: pageId, name: str(data.name) };
}

/** `GET /{page_id}/leadgen_forms?fields=id,name,status`. */
export async function fetchLeadgenForms(pageId: string, accessToken: string): Promise<LeadgenForm[]> {
  const data = await graphGetJson(
    `${encodeURIComponent(pageId)}/leadgen_forms`,
    { fields: 'id,name,status', limit: FORMS_LIMIT },
    accessToken
  );
  if (!Array.isArray(data.data)) throw new GraphLeadError('graph_invalid');
  const forms: LeadgenForm[] = [];
  for (const item of data.data) {
    const id = item && typeof item === 'object' ? str((item as Record<string, unknown>).id) : null;
    if (!id) throw new GraphLeadError('graph_invalid');
    const form = item as Record<string, unknown>;
    forms.push({ id, name: str(form.name) ?? id, status: str(form.status) });
  }
  return forms;
}

/**
 * `POST /{page_id}/subscribed_apps?subscribed_fields=leadgen` with the
 * Page token: without it Meta never delivers this Page's leads to the
 * app's webhook. Idempotent on Meta's side.
 */
export async function subscribePageToLeadgen(pageId: string, accessToken: string): Promise<void> {
  const data = await graphPostJson(
    `${encodeURIComponent(pageId)}/subscribed_apps`,
    { subscribed_fields: 'leadgen' },
    accessToken
  );
  if (data.success !== true) throw new GraphLeadError('graph_invalid');
}
