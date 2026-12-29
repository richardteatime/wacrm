import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import type { AccountRole } from '@/lib/auth/roles';
import { isUuid } from '@/lib/api/v1/pagination';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';
import { InputError } from './input';

// What the routes of packages, offers and clients have in common. People
// only read these tables: everything is written here, for their own account.

export interface Member {
  db: SupabaseClient;
  accountId: string;
  userId: string;
}

/** Runs it for whoever has at least that role, and answers in JSON. */
export async function forMember(
  role: AccountRole,
  run: (member: Member) => Promise<unknown>
): Promise<NextResponse> {
  try {
    const { accountId, userId } = await requireRole(role);
    const result = await run({ db: supabaseAdmin(), accountId, userId });
    return NextResponse.json(result ?? { ok: true });
  } catch (err) {
    return toSalesResponse(err);
  }
}

/** Whether it is one of the account's own people who is looking. */
export async function isMemberOf(accountId: string): Promise<boolean> {
  try {
    return (await getCurrentAccount()).accountId === accountId;
  } catch {
    // Not signed in, which is how the clients of the account come.
    return false;
  }
}

/** `code` says which problem it is, `error` says it to people. */
export function toSalesResponse(err: unknown): NextResponse {
  if (!(err instanceof InputError)) return toErrorResponse(err);
  const error = getT('Api')(`sales.${err.key}`, err.values);
  return NextResponse.json({ error, code: err.key }, { status: err.status });
}

export async function readBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

export function notFound(): InputError {
  return new InputError('notFound', undefined, 404);
}

/** An id from the address: anything else belongs to nobody. */
export function readId(value: unknown): string {
  if (typeof value === 'string' && isUuid(value)) return value;
  throw notFound();
}

/** Which call or instalment of a client, from the address as well. */
export function readNumber(value: string): number {
  if (/^[1-9]\d{0,3}$/.test(value)) return Number(value);
  throw notFound();
}
