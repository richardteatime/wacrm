import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  join(process.cwd(), 'supabase/migrations/075_lead_intake_route_repair.sql'),
  'utf8'
);

describe('075 lead intake route repair', () => {
  it('allows only the service role to change segment and tags', () => {
    expect(migration).toContain("current_user <> 'service_role'");
    expect(migration).toContain('NEW.segment');
    expect(migration).toContain('NEW.tags');
    expect(migration).toMatch(/service_role[\s\S]*segment[\s\S]*tags/);
  });

  it('removes only segment/tags from the immutable block and grants nothing', () => {
    const block = migration
      .split("RAISE EXCEPTION 'lead intake % routing")[1]
      .split('THEN')[1]
      .split('RAISE EXCEPTION')[0];
    expect(block).not.toMatch(/NEW\.(segment|tags)\b/);
    expect(migration).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(migration).not.toMatch(/^\s*GRANT\s+/im);
  });

  it('keeps every identity, attribution and answer field immutable', () => {
    for (const column of [
      'account_id',
      'external_id',
      'form_id',
      'campaign_id',
      'adset_id',
      'ad_id',
      'answers',
      'raw_payload',
      'lead_created_at',
    ]) {
      expect(migration).toContain(`NEW.${column}`);
    }
    expect(migration).toContain('lead intake % is immutable except contact_id and service-role route repair');
  });
});
