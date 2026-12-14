import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Static checks for migration 073: secrets are encrypted columns that
// browser roles can never read, writes are admin-only, rows are tenant
// scoped, and a page belongs to exactly one account.

const sql = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '073_meta_lead_ads.sql'),
  'utf8'
);
const flat = sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').toLowerCase();

function statements(pattern: RegExp): string[] {
  return flat.split(';').map((s) => s.trim()).filter((s) => pattern.test(s));
}

describe('073_meta_lead_ads.sql', () => {
  it('creates an account-scoped table with encrypted secret columns only', () => {
    expect(flat).toMatch(
      /create table if not exists meta_lead_ads_configs \(.*account_id uuid not null references accounts\(id\) on delete cascade/
    );
    for (const column of ['app_secret_encrypted', 'page_access_token_encrypted', 'verify_token_encrypted']) {
      expect(flat).toContain(`${column} text not null`);
    }
    expect(flat).not.toMatch(/\b(app_secret|page_access_token|verify_token) text\b/);
  });

  it('allows one configuration per page and per account', () => {
    expect(flat).toMatch(/constraint meta_lead_ads_configs_page_unique unique \(page_id\)/);
    expect(flat).toMatch(/constraint meta_lead_ads_configs_account_unique unique \(account_id\)/);
  });

  it('enables RLS with member reads and admin-only writes', () => {
    expect(flat).toContain('alter table meta_lead_ads_configs enable row level security');
    expect(flat).toMatch(/for select using \(is_account_member\(account_id\)\)/);
    expect(flat).toMatch(/for insert with check \(is_account_member\(account_id, 'admin'\)\)/);
    expect(flat).toMatch(
      /for update using \(is_account_member\(account_id, 'admin'\)\) with check \(is_account_member\(account_id, 'admin'\)\)/
    );
    expect(statements(/create policy .* for delete/)).toEqual([]);
  });

  it('never grants browser roles read access to secret columns', () => {
    expect(flat).toContain('revoke all on table meta_lead_ads_configs from anon, authenticated');
    const selectGrants = statements(/^grant select/);
    expect(selectGrants).toHaveLength(1);
    expect(selectGrants[0]).toMatch(/to authenticated$/);
    expect(selectGrants[0]).not.toContain('_encrypted');
    expect(selectGrants[0]).not.toMatch(/on table/);
    for (const grant of statements(/^grant .* to (anon|authenticated)/)) {
      expect(grant).not.toMatch(/grant all|grant (insert|update|select) on table/);
    }
    expect(statements(/^grant .* to anon/)).toEqual([]);
  });

  it('does not let a write move a config to another account', () => {
    const update = statements(/^grant update/)[0];
    expect(update).toBeDefined();
    expect(update).not.toContain('account_id');
  });
});
