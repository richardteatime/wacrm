import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import messages from '@app-messages';
import type { Message } from '@/types';
import { MessageBubble } from './message-bubble';

const voiceNote = (over: Partial<Message>) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <MessageBubble
        message={{
          id: 'm1',
          conversation_id: 'c1',
          sender_type: 'customer',
          content_type: 'audio',
          media_url: '/api/media/chat-media/voice.ogg',
          status: 'delivered',
          created_at: '2026-12-28T10:00:00.000Z',
          ...over,
        }}
      />
    </NextIntlClientProvider>
  );
const label = messages.Inbox.bubble.transcription;

describe('a voice note in the chat', () => {
  it('can be read under the player', () => {
    const html = voiceNote({ content_text: 'Vorrei un sito' });
    expect(html).toContain('<audio');
    expect(html).toContain(label);
    expect(html).toContain('Vorrei un sito');
  });

  it('can still be read when the recording is gone', () => {
    expect(
      voiceNote({ media_url: undefined, content_text: 'Vorrei un sito' })
    ).toContain('Vorrei un sito');
  });

  it('says nothing about a transcription there is not', () => {
    for (const over of [
      {},
      { content_text: '' },
      { sender_type: 'bot' as const, content_text: 'a caption nobody saw' },
    ]) {
      const html = voiceNote(over);
      expect(html).not.toContain(label);
      expect(html).not.toContain('nobody saw');
    }
  });
});
