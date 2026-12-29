import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatMessage } from '../types';
import { MEDIA_LABEL } from './messages';
import type { Initiative } from './prompt';

// The conversation as the lead agent reads it. Unlike the plain auto-reply
// context, nothing is skipped: the welcome template says what the lead is
// answering to, and a voice note left out would look like silence.

/** A whole chat: twenty replies of a few messages, and what they answer. */
export const MAX_TRANSCRIPT_MESSAGES = 100;
/** As long as WhatsApp allows: what they want may well come last. */
const MAX_MESSAGE_CHARS = 4096;
/** People say more than they write: this is six or seven minutes. */
const MAX_VOICE_NOTE_CHARS = 6000;

export const VOICE_NOTE = MEDIA_LABEL.audio;

/** How long a voice note may take to become text, before we go on without. */
const TRANSCRIPTION_MS = 90_000;

export interface TranscriptRow {
  sender_type: 'customer' | 'agent' | 'bot';
  content_type: string;
  content_text: string | null;
  media_type: string | null;
  template_name: string | null;
  status: string | null;
  error_code: number | null;
  message_id: string | null;
  created_at: string;
}

export interface Transcript {
  messages: ChatMessage[];
  /** WhatsApp id of the last thing the lead sent. */
  lastInboundId: string | null;
  /** A voice note just came in, and what it says is not there yet. */
  listening: boolean;
}

function rowText(row: TranscriptRow): string {
  const body = row.content_text?.trim() ?? '';
  if (row.sender_type === 'customer') {
    // Meta told us a message exists but not what it says.
    if (row.error_code !== null) return '[messaggio non leggibile]';
    const label =
      row.media_type === 'image/webp'
        ? '[sticker]'
        : MEDIA_LABEL[row.content_type];
    // Only we may say that a person of the company wrote something.
    const safe = body.replace(/\[\s*(operatore umano)\s*\]/gi, '($1)');
    return [label, safe].filter(Boolean).join(' ');
  }
  if (row.content_type === 'template') {
    return body || `[messaggio automatico: ${row.template_name ?? 'modello'}]`;
  }
  return [MEDIA_LABEL[row.content_type], body].filter(Boolean).join(' ');
}

export function toTranscript(rows: TranscriptRow[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const row of rows) {
    // A bounced message never reached the lead.
    if (row.sender_type !== 'customer' && row.status === 'failed') continue;
    const text = rowText(row).slice(
      0,
      row.content_type === 'audio' ? MAX_VOICE_NOTE_CHARS : MAX_MESSAGE_CHARS
    );
    if (!text) continue;
    messages.push({
      role: row.sender_type === 'customer' ? 'user' : 'assistant',
      content: row.sender_type === 'agent' ? `[operatore umano] ${text}` : text,
    });
  }
  return messages;
}

/** Where the lead stands, when the last word of the chat is not theirs. */
const STANDING: Record<Initiative['why'] | 'waiting', string> = {
  waiting: '(la persona aspetta una risposta al suo ultimo messaggio)',
  silence: '(la persona non ha ancora risposto)',
  missed_call: '(la persona non si è presentata alla chiamata)',
};

/**
 * Providers want a transcript that starts and ends on the user. Ours often
 * starts with the welcome template, and can end with an automatic message, or
 * with what we wrote before the lead went quiet.
 * What fills the gaps gives no orders: the model takes none from the chat.
 */
export function framed(
  messages: ChatMessage[],
  initiative?: Initiative
): ChatMessage[] {
  const out = [...messages];
  if (out[0]?.role !== 'user') {
    out.unshift({ role: 'user', content: '(inizio della chat)' });
  }
  // Their last word may be a "see you tomorrow" that never came true.
  const isOutdated =
    initiative?.why === 'missed_call' && !initiative.wroteSince;
  if (isOutdated || out[out.length - 1].role !== 'user') {
    const content = STANDING[initiative?.why ?? 'waiting'];
    out.push({ role: 'user', content });
  }
  return out;
}

export async function loadTranscript(
  db: SupabaseClient,
  conversationId: string
): Promise<Transcript> {
  const { data, error } = await db
    .from('messages')
    .select(
      'sender_type, content_type, content_text, media_type, template_name, status, error_code, message_id, created_at'
    )
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(MAX_TRANSCRIPT_MESSAGES);
  if (error) throw error;
  const newestFirst = (data ?? []) as TranscriptRow[];
  const lastInbound = newestFirst.find((m) => m.sender_type === 'customer');
  return {
    messages: toTranscript([...newestFirst].reverse()),
    lastInboundId: lastInbound?.message_id ?? null,
    listening: newestFirst.some(
      (m) =>
        m.sender_type === 'customer' &&
        m.content_type === 'audio' &&
        m.content_text === null &&
        Date.now() - Date.parse(m.created_at) < TRANSCRIPTION_MS
    ),
  };
}
