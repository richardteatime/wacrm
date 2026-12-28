import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_type: string
  content_text: string | null
}

const VOICE_NOTE = '[voice note, transcribed automatically] '

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Transcribed voice notes count as
 * text; the other non-text messages (media, templates, interactive) are
 * excluded — they carry no text to model.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text')
    .eq('conversation_id', conversationId)
    .in('content_type', ['text', 'audio'])
    // Not null either: a voice note nobody transcribed takes no place.
    .neq('content_text', '')
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .filter((m) => m.content_text && m.content_text.trim())
    // On audio of ours this is a caption that WhatsApp never showed.
    .filter((m) => m.content_type !== 'audio' || m.sender_type === 'customer')
    .map((m) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: `${m.content_type === 'audio' ? VOICE_NOTE : ''}${m.content_text!.trim()}`,
    }))
}
