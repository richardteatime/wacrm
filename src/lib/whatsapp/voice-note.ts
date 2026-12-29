import type { SupabaseClient } from '@supabase/supabase-js';
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import { loadAiConfig } from '@/lib/ai/config';
import { MAX_AUDIO_BYTES, transcribe } from '@/lib/ai/transcription';
import { AiError, type AiConfig } from '@/lib/ai/types';
import { downloadMedia, getMediaUrl } from './meta-api';

interface VoiceNote {
  accountId: string;
  conversationId: string;
  /** Our row in `messages`. */
  messageId: string;
  /** Meta's id of the recording. */
  mediaId: string;
  accessToken: string;
}

/**
 * Write what a voice note says on its message, and return it. Null when the
 * account does not transcribe them, or when nothing could be understood:
 * then it stays a recording, and the bot asks to write instead. Never throws,
 * as the rest of the webhook has to go on.
 */
export async function transcribeVoiceNote(
  db: SupabaseClient,
  note: VoiceNote
): Promise<string | null> {
  try {
    const config = await loadAiConfig(note.accountId);
    if (!config?.transcriptionModel) return null;
    const text = await listen(config, note).catch((err) => {
      console.error('[voice note] not transcribed:', note.messageId, err);
      return '';
    });
    await save(db, note, text);
    return text || null;
  } catch (err) {
    console.error('[voice note] not saved:', note.messageId, err);
    return null;
  }
}

const RETRY_AFTER_MS = 2_000;
const WORTH_A_RETRY = ['network_error', 'rate_limited', 'provider_error'];

async function listen(config: AiConfig, note: VoiceNote): Promise<string> {
  const { mediaId, accessToken } = note;
  const { url, mimeType } = await getMediaUrl({ mediaId, accessToken });
  const { buffer } = await downloadMedia({
    downloadUrl: url,
    accessToken,
    maxBytes: MAX_AUDIO_BYTES,
  });
  const audio = { data: buffer, mimeType };
  try {
    return await transcribe(config, audio);
  } catch (err) {
    if (!(err instanceof AiError && WORTH_A_RETRY.includes(err.code))) {
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    return transcribe(config, audio);
  }
}

async function save(
  db: SupabaseClient,
  { conversationId, messageId }: VoiceNote,
  text: string
): Promise<void> {
  const { error } = await db
    .from('messages')
    .update({ content_text: text })
    .eq('id', messageId);
  if (error) throw error;
  if (!text) return;

  // The chat list shows the last message: this one, unless another came in.
  const last = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (last.data?.id !== messageId) return;
  const preview = await db
    .from('conversations')
    .update({ last_message_text: text })
    .eq('id', conversationId);
  if (preview.error) throw preview.error;
}

/** By then a transcription is over, whatever happened to it. */
const CUT_SHORT_AFTER_MS = 4 * 60_000;
const CUT_SHORT_WITHIN_MS = 30 * 60_000;

/**
 * Answer the voice notes a restart cut short: stored, but not transcribed nor
 * seen by anything that comes after. The bot asks to write instead. Returns
 * how many there were.
 */
export async function recoverVoiceNotes(db: SupabaseClient): Promise<number> {
  // Elsewhere no voice note has a text, and none is missing.
  const configs = await db
    .from('ai_configs')
    .select('account_id')
    .eq('is_active', true)
    .not('transcription_model', 'is', null);
  if (configs.error) throw configs.error;
  const accounts = (configs.data ?? []).map((c) => c.account_id as string);
  if (accounts.length === 0) return 0;

  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const { data, error } = await db
    .from('messages')
    .select(
      'id, conversation_id, created_at, conversations!inner(account_id, contact_id)'
    )
    .eq('sender_type', 'customer')
    .eq('content_type', 'audio')
    .is('content_text', null)
    .gte('created_at', ago(CUT_SHORT_WITHIN_MS))
    .lt('created_at', ago(CUT_SHORT_AFTER_MS))
    .in('conversations.account_id', accounts);
  if (error) throw error;

  let recovered = 0;
  for (const row of data ?? []) {
    const claim = await db
      .from('messages')
      .update({ content_text: '' })
      .eq('id', row.id)
      .is('content_text', null)
      .select('id');
    if (claim.error) throw claim.error;
    if (claim.data.length === 0) continue;
    const conversation = row.conversations as unknown as {
      account_id: string;
      contact_id: string;
    };
    await dispatchInboundToAiReply({
      accountId: conversation.account_id,
      conversationId: row.conversation_id,
      contactId: conversation.contact_id,
      configOwnerUserId: '', // only signs answers to texts
      kind: 'other',
      receivedAt: row.created_at,
    });
    recovered++;
  }
  return recovered;
}
