// ============================================================
// GET  /api/account/members — list members (below).
// POST /api/account/members — admin+ creates a brand-new,
//      immediately login-ready user (email + password) directly in
//      the caller's account. No invitation and no confirmation email
//      is sent: the Auth user is created with `email_confirm: true`.
//      Existing users are never attached (duplicate email → 409).
//
// GET /api/account/members
//
// Lists every member of the caller's account. Any member can call
// it (the Members tab is shown to admins+, but agents/viewers see
// a read-only roster too).
//
// Field visibility
//   Sensitive fields (email) are returned only when the caller is
//   admin+. Agents and viewers see name + avatar + role + joined
//   date only. This mirrors the design decision from the planning
//   phase: "agent/viewer sees names only".
// ============================================================

import { NextResponse } from "next/server";

import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { canManageMembers, isAccountRole } from "@/lib/auth/roles";
import type { AccountMember } from "@/types";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

interface ProfileRow {
  user_id: string;
  full_name: string | null;
  email: string | null;
  avatar_url: string | null;
  account_role: string;
  created_at: string;
}

export async function GET() {
  try {
    const ctx = await getCurrentAccount();

    // RLS on profiles allows reading any row whose account matches
    // the caller's, so this query is naturally account-scoped.
    const { data, error } = await ctx.supabase
      .from("profiles")
      .select("user_id, full_name, email, avatar_url, account_role, created_at")
      .eq("account_id", ctx.accountId)
      .order("created_at", { ascending: true });

    if (error) {
      console.error("[GET /api/account/members] fetch error:", error);
      return NextResponse.json(
        { error: t('account.members.loadFailed') },
        { status: 500 },
      );
    }

    const canSeeEmails = canManageMembers(ctx.role);

    const members: AccountMember[] = (data as ProfileRow[]).flatMap((row) => {
      // Defensive: the DB enum should never let an unknown role
      // through, but if a migration ever broadens the enum without
      // updating TS, skip the row rather than crash the page.
      if (!isAccountRole(row.account_role)) return [];
      return [
        {
          user_id: row.user_id,
          full_name: row.full_name ?? "",
          email: canSeeEmails ? row.email : null,
          avatar_url: row.avatar_url,
          role: row.account_role,
          joined_at: row.created_at,
        },
      ];
    });

    return NextResponse.json({ members });
  } catch (err) {
    return toErrorResponse(err);
  }
}

// ------------------------------------------------------------
// POST — direct member creation
// ------------------------------------------------------------

const MAX_EMAIL_LEN = 254;
const MIN_PASSWORD_LEN = 12;
// GoTrue (bcrypt) rejects passwords longer than 72 characters.
const MAX_PASSWORD_LEN = 72;
const MAX_FULL_NAME_LEN = 120;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOG_PREFIX = "[POST /api/account/members]";

type CreatableRole = "admin" | "agent" | "viewer";

interface AuthErrorLike {
  code?: unknown;
  status?: unknown;
  message?: unknown;
}

function isDuplicateAuthError(error: AuthErrorLike): boolean {
  if (error.code === "email_exists" || error.code === "user_already_exists") {
    return true;
  }
  return (
    typeof error.message === "string" &&
    /already (?:been )?registered|already exists/i.test(error.message)
  );
}

// Logs only a category, the created user id and a non-sensitive
// error code. Never the request body, the email or the password.
function logFailure(
  category: string,
  userId: string | null,
  error?: { code?: unknown; status?: unknown } | null,
) {
  console.error(LOG_PREFIX, {
    category,
    userId,
    code: typeof error?.code === "string" ? error.code : null,
    status: typeof error?.status === "number" ? error.status : null,
  });
}

/**
 * Undo a half-created member. Order matters: `accounts.owner_user_id`
 * is ON DELETE RESTRICT, so the orphan personal account (whose
 * profile cascades with it) must go before the auth user.
 */
async function compensate(
  admin: ReturnType<typeof supabaseAdmin>,
  userId: string,
  personalAccountId: string | null,
) {
  let query = admin.from("accounts").delete().eq("owner_user_id", userId);
  if (personalAccountId) query = query.eq("id", personalAccountId);
  const { error: accountError } = await query;
  if (accountError) logFailure("compensate_account_failed", userId, accountError);

  const { error: userError } = await admin.auth.admin.deleteUser(userId);
  if (userError) logFailure("compensate_auth_user_failed", userId, userError);
}

function badRequest(key: string) {
  return NextResponse.json({ error: t(key) }, { status: 400 });
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("admin");

    const limit = checkRateLimit(
      `admin:memberCreate:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return badRequest("account.members.bodyInvalid");
    }
    const input = body as Record<string, unknown>;

    const email =
      typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!email || email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email)) {
      // Diagnostic only: never log the address or password. Production
      // rejected obviously valid addresses; record the primitive values
      // that led to the decision so the failing branch is observable.
      console.error(LOG_PREFIX, {
        category: 'email_invalid',
        inputType: typeof input.email,
        normalizedLength: email.length,
        regexSource: EMAIL_RE.source,
        regexResult: EMAIL_RE.test(email),
      });
      return badRequest("account.members.emailInvalid");
    }

    const password = input.password;
    if (
      typeof password !== "string" ||
      password.length < MIN_PASSWORD_LEN ||
      password.length > MAX_PASSWORD_LEN
    ) {
      return badRequest("account.members.passwordInvalid");
    }

    let fullName = "";
    if (input.fullName !== undefined && input.fullName !== null) {
      if (typeof input.fullName !== "string") {
        return badRequest("account.members.fullNameTooLong");
      }
      fullName = input.fullName.trim();
      if (fullName.length > MAX_FULL_NAME_LEN) {
        return badRequest("account.members.fullNameTooLong");
      }
    }

    const role = input.role;
    if (!isAccountRole(role) || role === "owner") {
      return badRequest("account.members.createRoleInvalid");
    }
    const createdRole: CreatableRole = role;

    const admin = supabaseAdmin();

    // Fast, friendly duplicate check. Auth's own uniqueness check
    // below stays authoritative.
    const { data: existing, error: precheckError } = await admin
      .from("profiles")
      .select("user_id")
      .eq("email", email)
      .limit(1);
    if (precheckError) {
      logFailure("email_precheck_failed", null, precheckError);
      return NextResponse.json(
        { error: t("account.members.createFailed") },
        { status: 500 },
      );
    }
    if (Array.isArray(existing) && existing.length > 0) {
      const existingUserId = (existing[0] as { user_id?: unknown })?.user_id;
      logFailure(
        'email_precheck_duplicate',
        typeof existingUserId === 'string' ? existingUserId : null,
      );
      return NextResponse.json(
        { error: t("account.members.emailExists") },
        { status: 409 },
      );
    }

    const { data: created, error: createError } =
      await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
    if (createError) {
      if (isDuplicateAuthError(createError)) {
        // Never attach or delete an existing user.
        logFailure('auth_duplicate', null, createError);
        return NextResponse.json(
          { error: t("account.members.emailExists") },
          { status: 409 },
        );
      }
      logFailure("auth_create_failed", null, createError);
      return NextResponse.json(
        { error: t("account.members.createFailed") },
        { status: 500 },
      );
    }

    const userId = created?.user?.id;
    if (typeof userId !== "string" || !userId) {
      logFailure("auth_create_missing_user", null);
      return NextResponse.json(
        { error: t("account.members.createFailed") },
        { status: 500 },
      );
    }

    // The signup trigger swallows its own errors, so confirm it
    // actually produced the profile + personal account.
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("account_id")
      .eq("user_id", userId)
      .maybeSingle();
    const personalAccountId =
      profile && typeof (profile as { account_id?: unknown }).account_id === "string"
        ? (profile as { account_id: string }).account_id
        : null;
    if (profileError || !personalAccountId) {
      logFailure("profile_missing", userId, profileError);
      await compensate(admin, userId, null);
      return NextResponse.json(
        { error: t("account.members.createFailed") },
        { status: 500 },
      );
    }

    const { error: attachError } = await admin.rpc("attach_created_member", {
      p_user_id: userId,
      p_account_id: ctx.accountId,
      p_role: createdRole,
    });
    if (attachError) {
      logFailure("attach_failed", userId, attachError);
      await compensate(admin, userId, personalAccountId);
      return NextResponse.json(
        { error: t("account.members.createFailed") },
        { status: 500 },
      );
    }

    return NextResponse.json(
      { member: { user_id: userId, email, role: createdRole } },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
