import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const migrationPath = join(process.cwd(), 'supabase', 'migrations', '077_push_subscriptions.sql')

function sql(): string {
  if (!existsSync(migrationPath)) throw new Error('077_push_subscriptions.sql is missing')
  // Strip comments so prose never satisfies (or trips) a structural match.
  return readFileSync(migrationPath, 'utf8').replace(/--[^\n]*/g, '')
}

describe('077 push_subscriptions migration', () => {
  it('creates the table with the required columns and a unique endpoint', () => {
    const s = sql()
    expect(s).toMatch(/create\s+table\s+if\s+not\s+exists\s+(?:public\.)?push_subscriptions\s*\(/i)
    expect(s).toMatch(/\bid\s+uuid\s+primary\s+key/i)
    expect(s).toMatch(/\baccount_id\s+uuid\s+not\s+null\s+references\s+(?:public\.)?accounts\s*\(\s*id\s*\)\s+on\s+delete\s+cascade/i)
    expect(s).toMatch(/\buser_id\s+uuid\s+not\s+null\s+references\s+auth\.users\s*\(\s*id\s*\)\s+on\s+delete\s+cascade/i)
    expect(s).toMatch(/\bendpoint\s+text\s+not\s+null\s+unique/i)
    expect(s).toMatch(/\bp256dh\s+text\s+not\s+null/i)
    expect(s).toMatch(/\bauth\s+text\s+not\s+null/i)
    expect(s).toMatch(/\buser_agent\s+text/i)
    expect(s).toMatch(/\bcreated_at\s+timestamptz\s+not\s+null\s+default\s+now\(\)/i)
    expect(s).toMatch(/\blast_success_at\s+timestamptz/i)
  })

  it('enables RLS with own-row SELECT and DELETE policies only', () => {
    const s = sql()
    expect(s).toMatch(/alter\s+table\s+(?:public\.)?push_subscriptions\s+enable\s+row\s+level\s+security/i)
    const policies = [...s.matchAll(/create\s+policy\s+\w+\s+on\s+(?:public\.)?push_subscriptions\s+for\s+(\w+)\s+(?:to\s+authenticated\s+)?using\s*\(([^;]*)\)\s*;/gi)]
    expect(policies.map((m) => m[1].toLowerCase()).sort()).toEqual(['delete', 'select'])
    for (const m of policies) expect(m[2]).toMatch(/\(\s*select\s+auth\.uid\(\)\s*\)\s*=\s*user_id|auth\.uid\(\)\s*=\s*user_id/i)
    expect(s).not.toMatch(/for\s+(insert|update|all)\b/i)
  })

  it('revokes anon entirely and grants authenticated only SELECT (without key columns) and DELETE', () => {
    const s = sql()
    expect(s).toMatch(/revoke\s+all\s+on\s+table\s+(?:public\.)?push_subscriptions\s+from\s+anon\s*,\s*authenticated\s*;/i)
    const grants = [...s.matchAll(/grant\s+([^;]*?)\s+on\s+(?:table\s+)?(?:public\.)?push_subscriptions\s+to\s+(\w+)\s*;/gi)]
    const toAnon = grants.filter((g) => g[2].toLowerCase() === 'anon')
    expect(toAnon).toHaveLength(0)
    const toAuth = grants.filter((g) => g[2].toLowerCase() === 'authenticated').map((g) => g[1].toLowerCase())
    expect(toAuth.some((g) => /^select\s*\(/.test(g))).toBe(true)
    expect(toAuth.some((g) => g === 'delete')).toBe(true)
    for (const g of toAuth) {
      expect(g).not.toMatch(/\b(insert|update|all)\b/)
      expect(g).not.toMatch(/\bp256dh\b|\bauth\b/)
    }
    expect(s).toMatch(/grant\s+all\s+on\s+table\s+(?:public\.)?push_subscriptions\s+to\s+service_role\s*;/i)
  })
})
