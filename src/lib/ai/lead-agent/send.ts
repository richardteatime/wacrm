import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAccountMetaCredentials } from '@/lib/flows/meta-send';
import { basenameFromUrl } from '@/lib/media/filename';
import { MediaAccessError } from '@/lib/storage/media-access';
import {
  persistBotMessage,
  resolveEngineRecipient,
  sendWithPhoneVariants,
  type EngineRecipient,
} from '@/lib/whatsapp/engine-send';
import {
  MetaApiError,
  sendMediaMessage,
  sendTemplateMessage,
  sendTextMessage,
} from '@/lib/whatsapp/meta-api';
import {
  renderTemplateBody,
  resolveTemplateRow,
  templateHeaderMediaUrl,
} from '@/lib/whatsapp/template-body';
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder';
import { fillTemplateVariables } from '@/lib/whatsapp/template-variables';
import type { LeadMessage } from './messages';

// Meta has no idempotency key, so a message is sent again only when it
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
    super(`message to the lead not sent (${failure})`, { cause });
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
  // A file we could not hand over: Meta was not asked yet.
  if (err instanceof MediaAccessError) return 'retry';
  const cause = (err as { cause?: { code?: string } } | null)?.cause;
  return NEVER_LEFT.has(cause?.code ?? '') ? 'retry' : 'uncertain';
}

async function deliver(
  db: SupabaseClient,
  recipient: EngineRecipient,
  send: (to: string) => Promise<{ messageId: string }>
): Promise<string> {
  try {
    return await sendWithPhoneVariants(
      db,
      recipient,
      async (to) => (await send(to)).messageId
    );
  } catch (err) {
    throw new LeadSendError(sendFailure(err), err);
  }
}

async function record(
  db: SupabaseClient,
  message: Parameters<typeof persistBotMessage>[1]
): Promise<void> {
  try {
    await persistBotMessage(db, message);
  } catch (err) {
    // The lead has it: a gap in the inbox is better than sending it twice.
    console.error('[lead agent] message sent but not recorded:', err);
  }
}

// Both throw `LeadSendError` once Meta is involved; anything thrown earlier
// (no recipient, no credentials, a STOP) means nothing was sent.

interface LeadRecipient {
  accountId: string;
  conversationId: string;
  contactId: string;
}

/** Send one message of the agent's reply and record it. */
export async function sendLeadMessage(
  db: SupabaseClient,
  args: LeadRecipient & {
    message: LeadMessage;
    /** See `resolveEngineRecipient`. */
    goodbye?: boolean;
  }
): Promise<void> {
  const { accountId, conversationId } = args;
  const { text, media } = args.message;
  const recipient = await resolveEngineRecipient(db, args);
  const credentials = await loadAccountMetaCredentials(db, accountId);
  const messageId = await deliver(db, recipient, (to) => {
    const target = { ...credentials, to };
    if (!media) {
      const previewUrl = /https?:\/\//.test(text);
      return sendTextMessage({ ...target, text, previewUrl });
    }
    const { kind, url: link } = media;
    return sendMediaMessage({
      ...target,
      accountId,
      kind,
      link,
      ...(kind === 'document'
        ? { filename: documentName(text, link) }
        : { caption: text }),
    });
  });
  await record(db, {
    accountId,
    conversationId,
    row: {
      content_type: media?.kind ?? 'text',
      content_text: text,
      media_url: media?.url ?? null,
      message_id: messageId,
      status: 'sent',
      ai_generated: true,
    },
    lastMessageText: text,
  });
}

/** Phones choose what opens a document by its extension. */
function documentName(title: string, url: string): string {
  const extension = /\.\w+$/.exec(basenameFromUrl(url))?.[0] ?? '';
  return title.toLowerCase().endsWith(extension) ? title : title + extension;
}

export interface LeadTemplate {
  template: string;
  language: string;
  /** May hold tokens, see `fillTemplateVariables`. */
  variables?: Record<string, string>;
}

/** The same for a template: the only thing WhatsApp allows after 24 hours. */
export async function sendLeadTemplate(
  db: SupabaseClient,
  args: LeadRecipient & LeadTemplate
): Promise<void> {
  const { accountId, conversationId, contactId, variables, language } = args;
  const templateName = args.template;
  const { row } = await resolveTemplateRow(
    db,
    accountId,
    templateName,
    language
  );
  if (!row) throw new Error(`no usable template ${templateName} (${language})`);
  const recipient = await resolveEngineRecipient(db, {
    accountId,
    conversationId,
    contactId,
    template: row,
  });
  const credentials = await loadAccountMetaCredentials(db, accountId);
  const params = await fillTemplateVariables(db, {
    accountId,
    contactId,
    variables,
    language,
  });
  // Throws here, before Meta, if the template wants more than it is given.
  buildSendComponents(row, { body: params });

  const messageId = await deliver(db, recipient, (to) =>
    sendTemplateMessage({
      ...credentials,
      to,
      accountId,
      templateName,
      language,
      template: row,
      params,
    })
  );
  const text = renderTemplateBody(row.body_text, params);
  await record(db, {
    accountId,
    conversationId,
    row: {
      content_type: 'template',
      content_text: text,
      media_url: templateHeaderMediaUrl(row),
      template_name: templateName,
      message_id: messageId,
      status: 'sent',
    },
    lastMessageText: text,
  });
}
