import { createHmac, timingSafeEqual } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';

import { MIN_VERIFY_TOKEN_LENGTH } from '@/lib/leads/meta-leadgen';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';

// Server-only storage for the in-CRM Meta Lead Ads connector (T4D,
// migration 073). Secrets are encrypted with the wacrm AES helpers and
// only ever decrypted here, on the server; nothing in this module
// returns them to a browser-facing response.

export const LEAD_ADS_TABLE = 'meta_lead_ads_configs';
/** Columns a browser may see (column-granted to `authenticated`). */
export const PUBLIC_CONFIG_COLUMNS = 'app_id, page_id, page_name, created_at, updated_at';
const SECRET_COLUMNS =
  'account_id, app_id, page_id, app_secret_encrypted, page_access_token_encrypted, verify_token_encrypted';

const LOG = '[meta-lead-ads]';
const META_ID = /^\d{1,32}$/;
/** Printable ASCII without whitespace: what Meta secrets and tokens are. */
const TOKEN = /^[\x21-\x7e]{1,2048}$/;

export type LeadAdsField = 'app_id' | 'page_id' | 'app_secret' | 'page_access_token' | 'verify_token';

export interface LeadAdsSaveInput {
  appId: string;
  pageId: string;
  /** null = keep the stored value (update only). */
  appSecret: string | null;
  pageAccessToken: string | null;
  verifyToken: string | null;
}

export type ParsedSave = { ok: true; value: LeadAdsSaveInput } | { ok: false; field: LeadAdsField };

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Validate a save body. Blank secrets mean "keep the stored one" and are
 * only allowed when a config already exists (`requireSecrets` false).
 */
export function parseLeadAdsSaveInput(body: unknown, requireSecrets: boolean): ParsedSave {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const appId = text(b.app_id);
  const pageId = text(b.page_id);
  if (!META_ID.test(appId)) return { ok: false, field: 'app_id' };
  if (!META_ID.test(pageId)) return { ok: false, field: 'page_id' };

  const secrets: [LeadAdsField, number][] = [
    ['app_secret', 1],
    ['page_access_token', 1],
    ['verify_token', MIN_VERIFY_TOKEN_LENGTH],
  ];
  const values: Record<string, string | null> = {};
  for (const [field, minLength] of secrets) {
    const value = text(b[field]);
    if (!value) {
      if (requireSecrets) return { ok: false, field };
      values[field] = null;
      continue;
    }
    if (!TOKEN.test(value) || value.length < minLength) return { ok: false, field };
    values[field] = value;
  }
  return {
    ok: true,
    value: {
      appId,
      pageId,
      appSecret: values.app_secret,
      pageAccessToken: values.page_access_token,
      verifyToken: values.verify_token,
    },
  };
}

/** Row columns for a save: metadata plus only the secrets provided, encrypted. */
export function leadAdsWriteColumns(input: LeadAdsSaveInput): Record<string, string> {
  const row: Record<string, string> = { app_id: input.appId, page_id: input.pageId };
  if (input.appSecret) row.app_secret_encrypted = encrypt(input.appSecret);
  if (input.pageAccessToken) row.page_access_token_encrypted = encrypt(input.pageAccessToken);
  if (input.verifyToken) row.verify_token_encrypted = encrypt(input.verifyToken);
  return row;
}

/** A stored configuration with decrypted secrets. Server-side only. */
export interface StoredLeadAdsConfig {
  accountId: string;
  appId: string;
  pageId: string;
  appSecret: string;
  pageAccessToken: string;
  verifyToken: string;
}

interface SecretRow {
  account_id: string;
  app_id: string;
  page_id: string;
  app_secret_encrypted: string;
  page_access_token_encrypted: string;
  verify_token_encrypted: string;
}

export class LeadAdsConfigUnreadableError extends Error {
  constructor() {
    super('config_unreadable');
    this.name = 'LeadAdsConfigUnreadableError';
  }
}

function decryptRow(row: SecretRow): StoredLeadAdsConfig {
  try {
    return {
      accountId: row.account_id,
      appId: row.app_id,
      pageId: row.page_id,
      appSecret: decrypt(row.app_secret_encrypted),
      pageAccessToken: decrypt(row.page_access_token_encrypted),
      verifyToken: decrypt(row.verify_token_encrypted),
    };
  } catch {
    throw new LeadAdsConfigUnreadableError();
  }
}

export interface StoredLeadAdsConfigs {
  /** Decrypted, usable configurations. */
  configs: StoredLeadAdsConfig[];
  /**
   * Pages whose secrets cannot be decrypted (rotated key, tampering).
   * Their Page stays bound to its account: the webhook must fail closed
   * for them and never route them to the env fallback.
   */
  unreadablePageIds: string[];
}

/**
 * Every stored configuration for the webhook. `db` must be the
 * service-role client. Throws on a database error; a row that cannot be
 * decrypted is reported in `unreadablePageIds` with a category log.
 */
export async function loadStoredLeadAdsConfigs(db: SupabaseClient): Promise<StoredLeadAdsConfigs> {
  const { data, error } = await db.from(LEAD_ADS_TABLE).select(SECRET_COLUMNS);
  if (error) throw new Error('lead ads config lookup failed');
  const out: StoredLeadAdsConfigs = { configs: [], unreadablePageIds: [] };
  for (const row of (data ?? []) as SecretRow[]) {
    try {
      out.configs.push(decryptRow(row));
    } catch {
      console.error(`${LOG} stored config unusable: config_unreadable`);
      out.unreadablePageIds.push(row.page_id);
    }
  }
  return out;
}

/**
 * One account's configuration, decrypted, or null when none is saved.
 * `db` must be the service-role client; the caller has already checked
 * the user's role for `accountId`. Throws LeadAdsConfigUnreadableError.
 */
export async function loadAccountLeadAdsConfig(
  db: SupabaseClient,
  accountId: string
): Promise<StoredLeadAdsConfig | null> {
  const { data, error } = await db
    .from(LEAD_ADS_TABLE)
    .select(SECRET_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw new Error('lead ads config lookup failed');
  return data ? decryptRow(data as SecretRow) : null;
}

/**
 * The secret among `secrets` that produced `signatureHeader`
 * (`sha256=<hex>` over the raw body), or null. Every candidate is
 * compared in constant time, like verifyMetaWebhookSignature.
 */
export function findSigningSecret(
  rawBody: string,
  signatureHeader: string | null,
  secrets: readonly string[]
): string | null {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return null;
  const presented = Buffer.from(signatureHeader);
  let match: string | null = null;
  for (const secret of new Set(secrets)) {
    const expected = Buffer.from(
      `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
    );
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) {
      match = secret;
    }
  }
  return match;
}
