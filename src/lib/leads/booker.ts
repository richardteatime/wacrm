import type { SupabaseClient } from '@supabase/supabase-js';

import type { CalendarEvent } from '@/lib/calendar/calcom';

import { ingestLead, recordAnswers } from './ingest';
import {
  normalizeLeadPayload,
  normalizeLeadPhone,
  type NormalizedLead,
} from './intake';
import { readLeadAccount } from './pipeline';
import { BOOKING_FORM_ID } from './routing';

/**
 * Who booked a call from the link, given the contact they are if we know
 * them. Theirs is a form like the others: it says what they want to talk
 * about, and often a better number than the one the ad had.
 *
 * Somebody new becomes a lead, minus the welcome, which they are past, and
 * the alert, since the call has its own. Returns the contact, or null for
 * somebody new without a usable number or in an account that takes no leads.
 */
export async function ingestBooker(
  db: SupabaseClient,
  accountId: string,
  { uid, title, name, emails, phones, answers }: CalendarEvent,
  contactId: string | null
): Promise<string | null> {
  const target = readLeadAccount(process.env);
  if (target?.accountId !== accountId) return contactId;

  const lead: NormalizedLead = {
    ...normalizeLeadPayload({
      form_id: BOOKING_FORM_ID,
      form_name: title,
      answers: [
        { question: 'full_name', answer: name },
        { question: 'phone_number', answer: phones.find(normalizeLeadPhone) },
        { question: 'email', answer: emails[0] },
        ...answers,
      ],
    }),
    externalId: `${BOOKING_FORM_ID}:${uid}`,
  };
  if (contactId) {
    if (lead.phone || lead.email) {
      await recordAnswers(db, accountId, contactId, lead);
    }
    return contactId;
  }
  if (!lead.phone) return null;
  const booker = await ingestLead(db, accountId, lead, target.pipeline, {
    dispatchSegmentAutomations: false,
    notify: false,
  });
  return booker.contactId;
}
