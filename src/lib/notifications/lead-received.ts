import type { SupabaseClient } from '@supabase/supabase-js';

import { sendPushToUsers } from '@/lib/push/send';

/** The intake fields a lead-arrival notification needs. */
export interface LeadReceivedIntake {
  id: string;
  contact_id: string | null;
  segment: string;
  name: string | null;
}

/** Roles alerted when a new lead arrives (T5F1, S20). */
const LEAD_ALERT_ROLES = ['owner', 'admin'] as const;

export const LEAD_RECEIVED_TITLE = 'New lead received';

/** In-app body: the lead's name and segment only, never phone/email/answers. */
export function leadReceivedBody(intake: Pick<LeadReceivedIntake, 'name' | 'segment'>): string {
  return [intake.name?.trim(), intake.segment].filter(Boolean).join(' · ');
}

function logFailure(stage: string): void {
  // Category only: never the database message, the lead, or its payload.
  console.error('[lead_received_notification_failed]', { stage });
}

/** Who hears about leads nobody is assigned to. Throws when unreadable. */
export async function leadAlertUserIds(db: SupabaseClient, accountId: string): Promise<string[]> {
  const { data, error } = await db
    .from('profiles')
    .select('user_id')
    .eq('account_id', accountId)
    .in('account_role', [...LEAD_ALERT_ROLES]);
  if (error) throw error;
  const userIds = ((data as { user_id: string | null }[] | null) ?? []).flatMap((r) =>
    r.user_id ? [r.user_id] : []
  );
  return [...new Set(userIds)];
}

/**
 * Create one `lead_received` notification per owner/admin of `accountId`
 * for a newly recorded lead intake.
 *
 * Best effort: any failure is logged by category and swallowed, so the
 * intake is never failed by its notification. Idempotent: the
 * UNIQUE (user_id, lead_intake_id) key from migration 076 turns a retry
 * into a no-op (ON CONFLICT DO NOTHING).
 */
export async function notifyLeadReceived(
  db: SupabaseClient,
  accountId: string,
  intake: LeadReceivedIntake
): Promise<void> {
  let stage = 'recipients';
  try {
    const userIds = await leadAlertUserIds(db, accountId);
    if (userIds.length === 0) return;

    stage = 'insert';
    const body = leadReceivedBody(intake);
    const { error: insertError } = await db.from('notifications').upsert(
      userIds.map((userId) => ({
        account_id: accountId,
        user_id: userId,
        type: 'lead_received',
        lead_intake_id: intake.id,
        contact_id: intake.contact_id,
        title: LEAD_RECEIVED_TITLE,
        body: body || null,
      })),
      { onConflict: 'user_id,lead_intake_id', ignoreDuplicates: true }
    );
    if (insertError) return logFailure(stage);

    // Standalone Node (Coolify) keeps the process alive after the response.
    // Do not delay intake on the push provider; the payload is generic.
    stage = 'push';
    void sendPushToUsers({ accountId, userIds, kind: 'lead_received' }).catch(() =>
      logFailure('push')
    );
  } catch {
    logFailure(stage);
  }
}
