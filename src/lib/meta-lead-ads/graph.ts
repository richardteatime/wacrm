import {
  GRAPH_LEAD_FIELDS,
  GraphLeadError,
  graphGetJson,
  graphPostJson,
} from '@/lib/leads/meta-leadgen';

import type { LeadgenForm } from './types';

// Graph reads for the Lead Ads connection test and forms list. Both use
// the shared bounded, Bearer-authenticated GET; errors are categories.

/** Graph caps one page of forms; more than this is not needed in the UI. */
const FORMS_LIMIT = '100';
/** One page of form leads (Graph's maximum page size). */
const LEADS_LIMIT = '100';
/** Upper bound of lead pages read per form in one backfill request. */
export const MAX_FORM_LEAD_PAGES = 10;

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
 * `GET /{form_id}/leads` with the Graph lead fields, every page up to
 * MAX_FORM_LEAD_PAGES. Paging follows only `paging.cursors.after` as a
 * query param while `paging.next` exists; the raw `next` URL is never
 * fetched (it may carry a token and points wherever Meta says). Every
 * item must be an object with a string id, else `graph_invalid`.
 */
export async function fetchFormLeads(
  formId: string,
  accessToken: string
): Promise<Record<string, unknown>[]> {
  const leads: Record<string, unknown>[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_FORM_LEAD_PAGES; page += 1) {
    const params: Record<string, string> = {
      fields: GRAPH_LEAD_FIELDS.join(','),
      limit: LEADS_LIMIT,
    };
    if (after) params.after = after;
    const data = await graphGetJson(`${encodeURIComponent(formId)}/leads`, params, accessToken);
    if (!Array.isArray(data.data)) throw new GraphLeadError('graph_invalid');
    for (const item of data.data) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new GraphLeadError('graph_invalid');
      }
      const lead = item as Record<string, unknown>;
      if (typeof lead.id !== 'string' || !lead.id.trim()) throw new GraphLeadError('graph_invalid');
      leads.push(lead);
    }
    const paging =
      data.paging && typeof data.paging === 'object' ? (data.paging as Record<string, unknown>) : null;
    const cursors =
      paging?.cursors && typeof paging.cursors === 'object'
        ? (paging.cursors as Record<string, unknown>)
        : null;
    const nextAfter = typeof cursors?.after === 'string' ? cursors.after : '';
    if (!paging?.next || !nextAfter) break;
    after = nextAfter;
  }
  return leads;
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
