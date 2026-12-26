import { NextResponse } from 'next/server';

import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { sendPushToUsers } from '@/lib/push/send';

// POST /api/push/test — admin-only live delivery check. Sends the same
// generic lead_received payload used by real alerts, never customer data.
// Defaults to the caller; an admin may test other members of this account.

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as unknown;
    const rawIds = body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).user_ids
      : undefined;
    if (rawIds !== undefined && !Array.isArray(rawIds)) {
      return NextResponse.json({ error: 'invalid_user_ids' }, { status: 400 });
    }
    const userIds = rawIds ?? [ctx.userId];
    if (userIds.length > 20 || userIds.some((id) => typeof id !== 'string' || !isUuid(id))) {
      return NextResponse.json({ error: 'invalid_user_ids' }, { status: 400 });
    }

    const result = await sendPushToUsers({ accountId: ctx.accountId, userIds, kind: 'lead_received' });
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return toErrorResponse(error);
  }
}
