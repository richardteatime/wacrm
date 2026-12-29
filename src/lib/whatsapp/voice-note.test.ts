import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiError } from '@/lib/ai/types';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

const h = vi.hoisted(() => ({
  loadAiConfig: vi.fn(),
  transcribe: vi.fn(),
  getMediaUrl: vi.fn(),
  downloadMedia: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
}));
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: h.loadAiConfig }));
vi.mock('@/lib/ai/transcription', () => ({
  transcribe: h.transcribe,
  MAX_AUDIO_BYTES: 25,
}));
vi.mock('./meta-api', () => ({
  getMediaUrl: h.getMediaUrl,
  downloadMedia: h.downloadMedia,
}));

import { recoverVoiceNotes, transcribeVoiceNote } from './voice-note';

const config = { transcriptionModel: 'gpt-transcribe' };
let db: FakeLeadDb;
const message = (id: string) => db.tables.messages.find((m) => m.id === id)!;
const preview = () => db.tables.conversations[0].last_message_text;
const listen = () =>
  transcribeVoiceNote(db as unknown as SupabaseClient, {
    accountId: 'acc',
    conversationId: 'conv',
    messageId: 'voice',
    mediaId: '77',
    accessToken: 'token',
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const mock of Object.values(h)) mock.mockReset();
  h.loadAiConfig.mockResolvedValue(config);
  h.getMediaUrl.mockResolvedValue({ url: 'https://m', mimeType: 'audio/ogg' });
  h.downloadMedia.mockResolvedValue({ buffer: Buffer.from('ogg') });
  h.transcribe.mockResolvedValue('Vorrei un sito.');

  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.tables.conversations = [{ id: 'conv', last_message_text: '[audio]' }];
  db.rawInsert('messages', {
    id: 'voice',
    conversation_id: 'conv',
    content_type: 'audio',
    content_text: null,
    created_at: '2026-01-01T10:00:00.000Z',
  });
});
afterEach(() => vi.useRealTimers());

describe('transcribeVoiceNote', () => {
  it('writes what they said on the message and in the chat list', async () => {
    await expect(listen()).resolves.toBe('Vorrei un sito.');
    expect(h.downloadMedia).toHaveBeenCalledWith({
      downloadUrl: 'https://m',
      accessToken: 'token',
      maxBytes: 25, // as much as the service takes
    });
    expect(h.transcribe).toHaveBeenCalledWith(config, {
      data: Buffer.from('ogg'),
      mimeType: 'audio/ogg',
    });
    expect(message('voice').content_text).toBe('Vorrei un sito.');
    expect(preview()).toBe('Vorrei un sito.');
  });

  it('leaves the chat list alone when something newer came in', async () => {
    db.rawInsert('messages', {
      conversation_id: 'conv',
      content_text: 'Ci siete?',
      created_at: '2026-01-01T10:00:05.000Z',
    });
    db.tables.conversations[0].last_message_text = 'Ci siete?';
    await listen();
    expect(message('voice').content_text).toBe('Vorrei un sito.');
    expect(preview()).toBe('Ci siete?');
  });

  it('downloads nothing for an account that does not want it', async () => {
    for (const off of [null, { transcriptionModel: null }]) {
      h.loadAiConfig.mockResolvedValue(off);
      await expect(listen()).resolves.toBeNull();
    }
    expect(h.getMediaUrl).not.toHaveBeenCalled();
    expect(message('voice').content_text).toBeNull();
  });

  it('tries again when the service was only busy', async () => {
    h.transcribe.mockRejectedValueOnce(
      new AiError('busy', { code: 'rate_limited' })
    );
    const heard = listen();
    await vi.runAllTimersAsync();
    await expect(heard).resolves.toBe('Vorrei un sito.');
  });

  // Empty and not null: the bot stops waiting for the text, and asks to write.
  it('marks a voice note nobody could understand', async () => {
    const failures: [string, () => void, number][] = [
      ['silent', () => h.transcribe.mockResolvedValue(''), 1],
      [
        'refused key',
        () =>
          h.transcribe.mockRejectedValue(
            new AiError('no', { code: 'invalid_key' })
          ),
        1,
      ],
      [
        'service down',
        () =>
          h.transcribe.mockRejectedValue(
            new AiError('no', { code: 'provider_error' })
          ),
        2,
      ],
      ['gone', () => h.downloadMedia.mockRejectedValue(new Error('404')), 0],
    ];
    for (const [name, fail, calls] of failures) {
      h.transcribe.mockReset();
      fail();
      message('voice').content_text = null;
      const heard = listen();
      await vi.runAllTimersAsync();
      await expect(heard, name).resolves.toBeNull();
      expect(message('voice').content_text, name).toBe('');
      expect(h.transcribe, name).toHaveBeenCalledTimes(calls);
    }
    expect(preview()).toBe('[audio]');
  });

  it('never throws, whatever breaks', async () => {
    h.loadAiConfig.mockRejectedValue(new Error('no key'));
    await expect(listen()).resolves.toBeNull();
  });
});

describe('recoverVoiceNotes', () => {
  const recover = () => recoverVoiceNotes(db as unknown as SupabaseClient);
  const NOW = Date.parse('2026-01-01T10:10:00.000Z');

  beforeEach(() => {
    vi.setSystemTime(NOW);
    db.rawInsert('ai_configs', {
      account_id: 'acc',
      is_active: true,
      transcription_model: 'gpt-transcribe',
    });
    Object.assign(message('voice'), {
      sender_type: 'customer',
      conversations: { account_id: 'acc', contact_id: 'ct' },
    });
  });

  it('has the bot answer the one a restart cut short, once', async () => {
    await expect(recover()).resolves.toBe(1);
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledWith({
      accountId: 'acc',
      conversationId: 'conv',
      contactId: 'ct',
      configOwnerUserId: '',
      kind: 'other',
      receivedAt: message('voice').created_at,
    });
    expect(message('voice').content_text).toBe('');
    await expect(recover()).resolves.toBe(0);
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledTimes(1);
  });

  it('answers it once when two runs find it together', async () => {
    const runs = await Promise.all([recover(), recover()]);
    expect(runs.sort()).toEqual([0, 1]);
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ['transcribed', () => (message('voice').content_text = 'Ciao')],
    ['tried in vain', () => (message('voice').content_text = '')],
    ['ours', () => (message('voice').sender_type = 'agent')],
    ['still being listened to', () => vi.setSystemTime(NOW - 7 * 60_000)],
    ['of another time', () => vi.setSystemTime(NOW + 60 * 60_000)],
    [
      'never to be transcribed',
      () => (db.tables.ai_configs[0].transcription_model = null),
    ],
    [
      'of an account that turned its AI off',
      () => (db.tables.ai_configs[0].is_active = false),
    ],
    [
      'of an account that does not transcribe',
      () =>
        (message('voice').conversations = {
          account_id: 'other',
          contact_id: 'ct',
        }),
    ],
  ])('leaves alone one that is %s', async (_name, change) => {
    change();
    await expect(recover()).resolves.toBe(0);
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled();
  });
});
