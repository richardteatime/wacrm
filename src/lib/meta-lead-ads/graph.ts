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

/** Read-only app metadata used to diagnose delivery eligibility. */
export async function fetchLeadAdsApp(
  appId: string,
  appSecret: string
): Promise<{ id: string; name: unknown; mode: unknown }> {
  const appToken = `${appId}|${appSecret}`;
  const data = await graphGetJson(
    encodeURIComponent(appId),
    { fields: 'id,name,mode' },
    appToken
  );
  if (String(data.id ?? '') !== appId) throw new GraphLeadError('graph_invalid');
  return { id: appId, name: data.name, mode: data.mode };
}

/** Read-only, sanitized app subscriptions for the activation safety check. */
export async function fetchAppSubscriptions(
  appId: string,
  appSecret: string
): Promise<{ object: unknown; callback_url: unknown; active: unknown; fields: unknown }[]> {
  const appToken = `${appId}|${appSecret}`;
  const data = await graphGetJson(`${encodeURIComponent(appId)}/subscriptions`, {}, appToken);
  if (!Array.isArray(data.data)) throw new GraphLeadError('graph_invalid');
  return data.data.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new GraphLeadError('graph_invalid');
    }
    const sub = item as Record<string, unknown>;
    return {
      object: sub.object,
      callback_url: sub.callback_url,
      active: sub.active,
      fields: sub.fields,
    };
  });
}

/** One `GET /{app_id}/subscriptions` entry, narrowed to what matters. */
function isLeadgenPageSubscription(item: unknown, callbackUrl: string): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new GraphLeadError('graph_invalid');
  const sub = item as Record<string, unknown>;
  if (sub.object !== 'page' || sub.active !== true || sub.callback_url !== callbackUrl) return false;
  if (!Array.isArray(sub.fields)) return false;
  return sub.fields.some((field) => {
    if (field === 'leadgen') return true;
    return !!field && typeof field === 'object' && (field as Record<string, unknown>).name === 'leadgen';
  });
}

/**
 * Ensure the app-level webhook subscription Meta needs before it delivers
 * any Page's `leadgen` events: `GET /{app_id}/subscriptions` and, unless an
 * active `page` subscription with this callback and the `leadgen` field
 * exists, `POST /{app_id}/subscriptions` (object=page, fields=leadgen,
 * callback_url, verify_token). The app access token `${appId}|${appSecret}`
 * is built here and travels only in the Bearer header; it is never logged
 * or returned. Errors are GraphLeadError categories.
 */
export async function ensureAppLeadgenSubscription(
  appId: string,
  appSecret: string,
  callbackUrl: string,
  verifyToken: string
): Promise<void> {
  const appToken = `${appId}|${appSecret}`;
  const path = `${encodeURIComponent(appId)}/subscriptions`;
  const data = await graphGetJson(path, {}, appToken);
  if (!Array.isArray(data.data)) throw new GraphLeadError('graph_invalid');
  if (data.data.some((item) => isLeadgenPageSubscription(item, callbackUrl))) return;
  const created = await graphPostJson(
    path,
    { object: 'page', fields: 'leadgen', callback_url: callbackUrl, verify_token: verifyToken },
    appToken
  );
  if (created.success !== true) throw new GraphLeadError('graph_invalid');
}
