import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAccountMetaCredentials } from '@/lib/flows/meta-send';
import {
  persistBotMessage,
  resolveEngineRecipient,
  sendWithPhoneVariants,
} from '@/lib/whatsapp/engine-send';
import { MetaApiError, sendTextMessage } from '@/lib/whatsapp/meta-api';

// Meta has no idempotency key, so a reply is sent again only when it
// surely never left. What the caller may do next is the whole point here:
//   retry      it did not leave, and it may work later
//   refused    it did not leave, and trying again will not help
//   uncertain  it may have left: only a person can tell

export type SendFailure = 'retry' | 'refused' | 'uncertain';

export class LeadSendError extends Error {
  constructor(
    readonly failure: SendFailure,
    cause?: unknown
  ) {
    super(`lead reply not sent (${failure})`, { cause });
    this.name = 'LeadSendError';
  }
}

/** Meta error codes that pass on their own: outages and rate limits. */
const TEMPORARY_META_CODES = new Set([
  2, 4, 80007, 130429, 131000, 131016, 131048, 131056,
]);

/** Connection errors raised before anything could reach Meta. */
const NEVER_LEFT = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
]);

function sendFailure(err: unknown): SendFailure {
  if (err instanceof MetaApiError) {
    const { httpStatus, code } = err;
    // A 5xx without Meta's own code comes from a gateway in front of it,
    // which may have passed the message on. Except 503: it never tried.
    if (httpStatus >= 500 && httpStatus !== 503 && code === null) {
      return 'uncertain';
    }
    const temporary =
      httpStatus >= 500 ||
      httpStatus === 429 ||
      TEMPORARY_META_CODES.has(code ?? 0);
    return temporary ? 'retry' : 'refused';
  }
  const cause = (err as { cause?: { code?: string } } | null)?.cause;
  return NEVER_LEFT.has(cause?.code ?? '') ? 'retry' : 'uncertain';
}

/**
 * Send the agent's reply and record it. Throws `LeadSendError` once Meta is
 * involved; anything thrown earlier (no recipient, no credentials, a STOP)
 * means nothing was sent.
 */
export async function sendLeadReply(
  db: SupabaseClient,
  args: {
    accountId: string;
    conversationId: string;
    contactId: string;
    text: string;
    /** See `resolveEngineRecipient`. */
    goodbye?: boolean;
  }
): Promise<void> {
  const { accountId, conversationId, text } = args;
  const recipient = await resolveEngineRecipient(db, args);
  const credentials = await loadAccountMetaCredentials(db, accountId);

  let messageId: string;
  try {
    messageId = await sendWithPhoneVariants(db, recipient, async (to) => {
      const sent = await sendTextMessage({ ...credentials, to, text });
      return sent.messageId;
    });
  } catch (err) {
    throw new LeadSendError(sendFailure(err), err);
  }

  try {
    await persistBotMessage(db, {
      accountId,
      conversationId,
      row: {
        content_type: 'text',
        content_text: text,
        message_id: messageId,
        status: 'sent',
        ai_generated: true,
      },
      lastMessageText: text,
    });
  } catch (err) {
    // The lead has it: a gap in the inbox is better than sending it twice.
    console.error('[lead agent] reply sent but not recorded:', err);
  }
}
