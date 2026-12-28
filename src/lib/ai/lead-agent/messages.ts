// What a reply of the lead agent is made of. No server code in here: the
// playground shows the same messages at the same pace.

/** One WhatsApp message, as it waits in `ai_turn_jobs.messages`. */
export interface LeadMessage {
  text: string;
}

/** At most this many in a row, or it is no longer a chat. */
export const MAX_MESSAGES = 3;

const MIN_PAUSE_MS = 1_200;
const PER_CHAR_MS = 35;
const MAX_PAUSE_MS = 6_000;

/**
 * How long to wait before the next message in a row: about what a quick
 * hand needs to write it. A link is pasted, so it costs nothing.
 */
export function typingMs({ text }: LeadMessage): number {
  const typed = text.replace(/https?:\/\/\S+/g, '').trim().length;
  return Math.min(MIN_PAUSE_MS + typed * PER_CHAR_MS, MAX_PAUSE_MS);
}

/** Everything the lead reads, to check it as a whole. */
export function fullText(messages: string[]): string {
  return messages.join('\n');
}
