import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { nudgeSilentLeads, sendDueFollowUps } from '@/lib/ai/lead-agent/follow-ups'
import { queueLostTurns, runDueLeadTurns } from '@/lib/ai/lead-agent/queue'
import { remindAboutClients } from '@/lib/sales/alerts'
import { recoverVoiceNotes } from '@/lib/whatsapp/voice-note'

export const maxDuration = 60
/** Leaves the last thing started some time to finish. */
const BUDGET_MS = 45_000

/**
 * Run the lead agent's due turns (retries after a provider outage, and
 * turns whose process died before running them), then write to the leads who
 * stopped answering, then answer the voice notes a restart cut short, then
 * tell the team what is due for its clients. Meant to be hit every minute
 * (Vercel Cron / external pinger) with the shared secret in the
 * `x-cron-secret` header, like the automations and flows crons.
 *
 * Overlapping calls are safe: turns are claimed with SKIP LOCKED, and so
 * are the leads to write to.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const expectedBuf = Buffer.from(expected)
  if (
    supplied.length !== expectedBuf.length ||
    !timingSafeEqual(supplied, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const deadline = Date.now() + BUDGET_MS
    const timeLeft = () => deadline - Date.now()
    // Who is waiting for an answer comes first.
    await queueLostTurns(supabaseAdmin()).catch((err) =>
      console.error('[ai/cron] lost turns not looked for:', err),
    )
    const processed = await runDueLeadTurns({ concurrency: 3, budgetMs: timeLeft() })
    const nudges = await nudgeSilentLeads(timeLeft())
    const followUps = await sendDueFollowUps(timeLeft())
    await recoverVoiceNotes(supabaseAdmin())
    const reminders = await remindAboutClients(supabaseAdmin())
    return NextResponse.json({ processed, nudges, follow_ups: followUps, reminders })
  } catch (err) {
    console.error('[ai/cron] run failed:', err)
    return NextResponse.json({ error: 'run failed' }, { status: 500 })
  }
}
