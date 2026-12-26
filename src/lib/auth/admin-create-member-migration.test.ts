import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = join(
  process.cwd(),
  "supabase",
  "migrations",
  "074_admin_create_member.sql",
);

function readMigration(): string {
  if (!existsSync(migrationPath)) throw new Error("074_admin_create_member.sql is missing");
  return readFileSync(migrationPath, "utf8");
}

function functionHeader(sql: string): string {
  const start = sql.search(/create\s+or\s+replace\s+function\s+public\.attach_created_member\s*\(/i);
  if (start < 0) throw new Error("attach_created_member is not defined");
  return sql.slice(start, sql.indexOf("$$", start));
}

function functionBody(sql: string): string {
  const start = sql.search(/create\s+or\s+replace\s+function\s+public\.attach_created_member\s*\(/i);
  const bodyStart = sql.indexOf("$$", start);
  const bodyEnd = sql.indexOf("$$", bodyStart + 2);
  return sql.slice(bodyStart + 2, bodyEnd);
}

const signature = "public\\.attach_created_member\\s*\\(\\s*uuid\\s*,\\s*uuid\\s*,\\s*(?:public\\.)?account_role_enum\\s*\\)";

describe("074 attach_created_member migration", () => {
  it("defines a SECURITY DEFINER function with a pinned, safe search_path", () => {
    const header = functionHeader(readMigration());
    expect(header).toMatch(/p_user_id\s+uuid/i);
    expect(header).toMatch(/p_account_id\s+uuid/i);
    expect(header).toMatch(/p_role\s+(?:public\.)?account_role_enum/i);
    expect(header).toMatch(/security\s+definer/i);
    expect(header).toMatch(/set\s+search_path\s*=\s*(?:''|public|pg_catalog\s*,\s*public)\s/i);
  });

  it("is executable by service_role only", () => {
    const sql = readMigration();
    expect(sql).toMatch(new RegExp(`alter\\s+function\\s+${signature}\\s+owner\\s+to\\s+postgres`, "i"));
    expect(sql).toMatch(
      new RegExp(`revoke\\s+all\\s+on\\s+function\\s+${signature}\\s+from\\s+public\\s*,\\s*anon\\s*,\\s*authenticated\\s*;`, "i"),
    );
    expect(sql).toMatch(
      new RegExp(`grant\\s+execute\\s+on\\s+function\\s+${signature}\\s+to\\s+service_role\\s*;`, "i"),
    );
    expect(sql).not.toMatch(new RegExp(`grant\\s+execute\\s+on\\s+function\\s+${signature}\\s+to\\s+[^;]*\\b(anon|authenticated|public)\\b`, "i"));
  });

  it("refuses the owner role and a missing target account", () => {
    const body = functionBody(readMigration());
    expect(body).toMatch(/p_role\s*=\s*'owner'/i);
    expect(body).toMatch(/from\s+public\.accounts\s+where\s+id\s*=\s*p_account_id/i);
  });

  it("locks the new user's profile and personal account and requires sole ownership", () => {
    const body = functionBody(readMigration());
    expect(body).toMatch(/from\s+public\.profiles\s+p\s+join\s+public\.accounts\s+a/i);
    expect(body).toMatch(/for\s+update\s+of\s+p\s*,\s*a/i);
    expect(body).toMatch(/v_personal_owner\s+is\s+distinct\s+from\s+p_user_id/i);
    expect(body).toMatch(/v_current_role\s+is\s+distinct\s+from\s+'owner'/i);
    expect(body).toMatch(/v_personal_account_id\s*=\s*p_account_id/i);
    expect(body).toMatch(
      /from\s+public\.profiles\s+where\s+account_id\s*=\s*v_personal_account_id\s+and\s+user_id\s*<>\s*p_user_id/i,
    );
  });

  it("only attaches a freshly created auth user", () => {
    const body = functionBody(readMigration());
    expect(body).toMatch(/from\s+auth\.users\s+u\s+where\s+u\.id\s*=\s*p_user_id/i);
    expect(body).toMatch(/v_user_created_at\s*<\s*now\(\)\s*-\s*interval\s*'15 minutes'/i);
  });

  it("moves the profile and then deletes the orphan personal account", () => {
    const body = functionBody(readMigration());
    const update = body.search(
      /update\s+public\.profiles\s+set\s+account_id\s*=\s*p_account_id\s*,\s*account_role\s*=\s*p_role\s+where\s+user_id\s*=\s*p_user_id/i,
    );
    const del = body.search(
      /delete\s+from\s+public\.accounts\s+where\s+id\s*=\s*v_personal_account_id\s+and\s+owner_user_id\s*=\s*p_user_id/i,
    );
    expect(update).toBeGreaterThan(-1);
    expect(del).toBeGreaterThan(update);
  });

  it("only references schema-qualified tables", () => {
    const body = functionBody(readMigration());
    // Skip `FOR UPDATE OF <alias>`, `IS DISTINCT FROM <param>` and
    // `INTO <variable>` — only real relation references must be qualified.
    const unqualified = [
      ...body
        .replace(/for\s+update\s+of\b/gi, "")
        .matchAll(/\b(?:from|join|update|into)\s+(?!public\.|auth\.)([a-z_]+)\b/gi),
    ]
      .map((m) => m[1].toLowerCase())
      .filter((name) => !name.startsWith("v_") && !name.startsWith("p_"));
    expect(unqualified).toEqual([]);
  });
});
