import { isUuid } from '@/lib/api/v1/pagination';
import { metaApiBase } from '@/lib/whatsapp/meta-version';
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature';

// Native Meta Lead Ads webhook support (migration test, T4B).
//
// Meta sends a signed `page` webhook whose `leadgen` changes carry only
// the lead id plus page/form/ad metadata. The answers are retrieved from
// the Graph API with a page access token, merged with that metadata, and
// handed to the T4 normalizer and ingest unchanged.

/** Leadgen deliveries are small; anything larger is rejected unparsed. */
export const MAX_LEADGEN_WEBHOOK_BYTES = 256 * 1024;
/** Upper bound for one Graph lead retrieval. */
export const GRAPH_LEAD_TIMEOUT_MS = 10_000;
/** Shortest accepted hub verify token; anything weaker fails closed. */
export const MIN_VERIFY_TOKEN_LENGTH = 16;

/** Lead fields requested from Graph (no credentials in this list). */
export const GRAPH_LEAD_FIELDS = [
  'id',
  'created_time',
  'field_data',
  'form_id',
  'ad_id',
  'ad_name',
  'adset_id',
  'adset_name',
  'campaign_id',
  'campaign_name',
  'platform',
  'is_organic',
] as const;

export interface MetaLeadgenConfig {
  verifyToken: string;
  pageAccessToken: string;
  accountId: string;
}

/**
 * Config from META_LEAD_VERIFY_TOKEN, META_PAGE_ACCESS_TOKEN,
 * META_APP_SECRET and LEAD_INTAKE_ACCOUNT_ID. Returns null (fail closed)
 * when any is missing or invalid.
 */
export function readMetaLeadgenConfig(
  env: Record<string, string | undefined>
): MetaLeadgenConfig | null {
  const verifyToken = env.META_LEAD_VERIFY_TOKEN ?? '';
  const pageAccessToken = (env.META_PAGE_ACCESS_TOKEN ?? '').trim();
  const accountId = (env.LEAD_INTAKE_ACCOUNT_ID ?? '').trim();
  if (verifyToken.length < MIN_VERIFY_TOKEN_LENGTH) return null;
  if (!pageAccessToken || /\s/.test(pageAccessToken)) return null;
  if (parseAppSecrets(env.META_APP_SECRET).length === 0) return null;
  if (!isUuid(accountId)) return null;
  return { verifyToken, pageAccessToken, accountId };
}

/** Metadata Meta puts on a `leadgen` change (all optional except the id). */
export interface LeadgenEvent {
  leadgenId: string;
  pageId: string | null;
  formId: string | null;
  adId: string | null;
  adsetId: string | null;
  createdTime: string | number | null;
}

export interface ParsedLeadgenWebhook {
  /** Unique leadgen events, in delivery order. */
  events: LeadgenEvent[];
  /** Count of non-leadgen changes deliberately skipped. */
  ignored: number;
}

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** A Meta id: a non-empty string or integer, at most 200 chars. */
function asId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (s && s.length <= 200 && /^[A-Za-z0-9_.:-]+$/.test(s)) return s;
  }
  return null;
}

function asTime(value: unknown): string | number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  return null;
}

/**
 * Validate a Meta `page` webhook body. Returns null when the envelope or
 * any leadgen change is malformed; non-leadgen changes are counted and
 * ignored. Repeated leadgen ids are collapsed to the first occurrence.
 */
export function parseLeadgenWebhook(body: unknown): ParsedLeadgenWebhook | null {
  if (!isDict(body) || body.object !== 'page' || !Array.isArray(body.entry)) return null;
  const events: LeadgenEvent[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  for (const entry of body.entry) {
    if (!isDict(entry)) return null;
    if (entry.changes === undefined) continue;
    if (!Array.isArray(entry.changes)) return null;
    for (const change of entry.changes) {
      if (!isDict(change)) return null;
      if (change.field !== 'leadgen') {
        ignored += 1;
        continue;
      }
      const value = change.value;
      if (!isDict(value)) return null;
      const leadgenId = asId(value.leadgen_id);
      if (!leadgenId) return null;
      if (seen.has(leadgenId)) continue;
      seen.add(leadgenId);
      events.push({
        leadgenId,
        pageId: asId(value.page_id) ?? asId(entry.id),
        formId: asId(value.form_id),
        adId: asId(value.ad_id),
        adsetId: asId(value.adgroup_id),
        createdTime: asTime(value.created_time),
      });
    }
  }
  return { events, ignored };
}

/** Failure categories; never carry tokens, URLs, or lead data. */
export type GraphLeadErrorKind = 'graph_timeout' | 'graph_error' | 'graph_invalid';

export class GraphLeadError extends Error {
  constructor(readonly kind: GraphLeadErrorKind) {
    super(kind);
    this.name = 'GraphLeadError';
  }
}

/**
 * One bounded Graph GET returning a JSON object. The token travels only
 * in the Authorization header, never in the URL. `path` segments must
 * already be validated ids. Errors carry a category only.
 */
export async function graphGetJson(
  path: string,
  params: Record<string, string>,
  accessToken: string,
  timeoutMs: number = GRAPH_LEAD_TIMEOUT_MS
): Promise<Dict> {
  return graphRequestJson('GET', path, params, accessToken, timeoutMs);
}

/** Same as {@link graphGetJson} but a POST (params travel in the query). */
export async function graphPostJson(
  path: string,
  params: Record<string, string>,
  accessToken: string,
  timeoutMs: number = GRAPH_LEAD_TIMEOUT_MS
): Promise<Dict> {
  return graphRequestJson('POST', path, params, accessToken, timeoutMs);
}

async function graphRequestJson(
  method: 'GET' | 'POST',
  path: string,
  params: Record<string, string>,
  accessToken: string,
  timeoutMs: number
): Promise<Dict> {
  const url = new URL(`${metaApiBase()}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method,
        headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch {
      throw new GraphLeadError(timedOut ? 'graph_timeout' : 'graph_error');
    }
    if (!res.ok) throw new GraphLeadError('graph_error');
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new GraphLeadError(timedOut ? 'graph_timeout' : 'graph_invalid');
    }
    if (!isDict(data)) throw new GraphLeadError('graph_invalid');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Retrieve one lead from the Graph API. The token travels only in the
 * Authorization header, never in the URL. Bounded by `timeoutMs`.
 */
export async function fetchGraphLead(
  leadgenId: string,
  accessToken: string,
  timeoutMs: number = GRAPH_LEAD_TIMEOUT_MS
): Promise<Dict> {
  const data = await graphGetJson(
    encodeURIComponent(leadgenId),
    { fields: GRAPH_LEAD_FIELDS.join(',') },
    accessToken,
    timeoutMs
  );
  if (asId(data.id) !== leadgenId || !Array.isArray(data.field_data)) {
    throw new GraphLeadError('graph_invalid');
  }
  return data;
}

/**
 * Merge a Graph lead with its webhook metadata into the payload shape the
 * T4 normalizer reads. Graph values win; change metadata fills gaps.
 * Only known keys are copied, so nothing else becomes an answer.
 */
export function buildLeadgenPayload(event: LeadgenEvent, graphLead: Dict): Dict {
  const pick = (key: string): unknown => {
    const v = graphLead[key];
    return v === undefined || v === null || v === '' ? undefined : v;
  };
  const payload: Dict = {
    leadgen_id: event.leadgenId,
    form_id: pick('form_id') ?? event.formId ?? undefined,
    page_id: event.pageId ?? undefined,
    campaign_id: pick('campaign_id'),
    campaign_name: pick('campaign_name'),
    adset_id: pick('adset_id') ?? event.adsetId ?? undefined,
    adset_name: pick('adset_name'),
    ad_id: pick('ad_id') ?? event.adId ?? undefined,
    ad_name: pick('ad_name'),
    platform: pick('platform'),
    is_organic: pick('is_organic'),
    created_time: pick('created_time') ?? event.createdTime ?? undefined,
    field_data: graphLead.field_data,
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] === undefined) delete payload[key];
  }
  return payload;
}
