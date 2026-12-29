import type { MediaHeaderKind } from '@/lib/whatsapp/media-header-types';

// What a reply of the lead agent is made of. No server code in here: the
// playground shows the same messages at the same pace.

/** One WhatsApp message, as it waits in `ai_turn_jobs.messages`. */
export interface LeadMessage {
  /** With a file: its caption, or the name of a document. */
  text: string;
  media?: { kind: MediaHeaderKind; url: string };
  /** Sent in place of `text`, which is how it reads. */
  template?: LeadTemplate;
}

export interface LeadTemplate {
  template: string;
  language: string;
  /** May hold tokens, see `fillTemplateVariables`. */
  variables?: Record<string, string>;
}

/** At most this many in a row, or it is no longer a chat. */
export const MAX_MESSAGES = 3;

/** How the model reads what is not text, whoever sent it. */
export const MEDIA_LABEL: Record<string, string> = {
  audio: '[messaggio vocale]',
  image: '[immagine]',
  video: '[video]',
  document: '[documento]',
  location: '[posizione]',
};

/** The message as the transcript will show it to the model later on. */
export function asRead({ text, media }: LeadMessage): string {
  return media ? `${MEDIA_LABEL[media.kind]} ${text}` : text;
}

const MIN_PAUSE_MS = 1_200;
const PER_CHAR_MS = 35;
const MAX_PAUSE_MS = 6_000;

/**
 * How long to wait before the next message in a row: about what a quick
 * hand needs to write it. Links and files are ready, so they cost nothing.
 */
export function typingMs({ text, media }: LeadMessage): number {
  const typed = media ? '' : text.replace(/https?:\/\/\S+/g, '').trim();
  return Math.min(MIN_PAUSE_MS + typed.length * PER_CHAR_MS, MAX_PAUSE_MS);
}

/** Everything the lead reads, to check it as a whole. */
export function fullText(messages: string[]): string {
  return messages.join('\n');
}

/** `message` without the sentences that may not go out. */
export function withoutSentences(
  message: string,
  isUnfit: (sentence: string) => boolean
): string {
  return message
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !isUnfit(sentence))
    .join(' ')
    .trim();
}
