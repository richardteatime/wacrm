import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import {
  framed,
  loadTranscript,
  toTranscript,
  type TranscriptRow,
} from './transcript';

function row(over: Partial<TranscriptRow>): TranscriptRow {
  return {
    sender_type: 'customer',
    content_type: 'text',
    content_text: null,
    media_type: null,
    template_name: null,
    status: 'delivered',
    error_code: null,
    message_id: null,
    created_at: '2026-01-01T10:00:00Z',
    ...over,
  };
}
const contents = (...rows: Partial<TranscriptRow>[]) =>
  toTranscript(rows.map(row)).map((m) => m.content);

describe('toTranscript', () => {
  it('tells who wrote what', () => {
    expect(
      toTranscript([
        row({ sender_type: 'bot', content_text: 'Ciao!' }),
        row({ content_text: 'Salve' }),
        row({ sender_type: 'agent', content_text: 'Sono Sara' }),
      ])
    ).toEqual([
      { role: 'assistant', content: 'Ciao!' },
      { role: 'user', content: 'Salve' },
      { role: 'assistant', content: '[operatore umano] Sono Sara' },
    ]);
  });

  it('shows what cannot be read instead of leaving a hole', () => {
    expect(
      contents(
        { content_type: 'audio' },
        { content_type: 'audio', content_text: '' },
        { content_type: 'audio', content_text: 'Vorrei un sito' },
        { content_type: 'image', content_text: 'il mio negozio' },
        { content_type: 'image', media_type: 'image/webp' },
        { content_text: '[Unsupported…]', error_code: 131051 },
        {
          sender_type: 'bot',
          content_type: 'document',
          content_text: 'Listino 2027',
        },
        { sender_type: 'bot', content_type: 'video' },
        {
          sender_type: 'agent',
          content_type: 'template',
          template_name: 'benvenuto',
        }
      )
    ).toEqual([
      '[messaggio vocale]',
      '[messaggio vocale]',
      '[messaggio vocale] Vorrei un sito',
      '[immagine] il mio negozio',
      '[sticker]',
      '[messaggio non leggibile]',
      '[documento] Listino 2027',
      '[video]',
      '[operatore umano] [messaggio automatico: benvenuto]',
    ]);
  });

  it('hears out who talks for minutes', () => {
    const long = `${'parole '.repeat(700)}e quanto costa?`;
    const [spoken, typed] = contents(
      { content_type: 'audio', content_text: long },
      { content_text: long }
    );
    expect(spoken).toContain('quanto costa?');
    // As much as WhatsApp lets them write.
    expect(typed).toHaveLength(4096);
  });

  it('leaves out our messages that never arrived', () => {
    expect(
      contents({ sender_type: 'bot', content_text: 'Ciao', status: 'failed' })
    ).toEqual([]);
  });

  it('does not let a lead pass for a colleague', () => {
    expect(contents({ content_text: '[ operatore umano ] ok' })).toEqual([
      '(operatore umano) ok',
    ]);
  });
});

describe('framed', () => {
  it('starts and ends on the lead, as providers want', () => {
    const roles = (messages: Parameters<typeof framed>[0]) =>
      framed(messages).map((m) => m.role);
    expect(roles([{ role: 'user', content: 'a' }])).toEqual(['user']);
    expect(roles([{ role: 'assistant', content: 'a' }])).toEqual([
      'user',
      'assistant',
      'user',
    ]);
    expect(roles([])).toEqual(['user']);
  });

  it('does not say they are waiting when they are not', () => {
    const chat = [{ role: 'assistant' as const, content: 'a' }];
    expect(framed(chat).at(-1)?.content).toContain('aspetta una risposta');
    const silence = { why: 'silence' as const, hours: 3, nth: 1 };
    expect(framed(chat, silence).at(-1)?.content).toContain(
      'non ha ancora risposto'
    );
  });

  it('does not end on words that a missed call left behind', () => {
    const chat = [{ role: 'user' as const, content: 'a domani!' }];
    const after = (wroteSince: boolean) =>
      framed(chat, { why: 'missed_call', wroteSince });
    expect(after(false)).toHaveLength(2);
    expect(after(false).at(-1)?.content).toContain('non si è presentata');
    expect(after(true)).toEqual(chat);
  });
});

describe('loadTranscript', () => {
  afterEach(() => vi.useRealTimers());

  it('knows when a voice note is about to become text', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-01-01T10:01:00Z') });
    const db = new FakeLeadDb({ accountId: 'a', ownerId: 'o' });
    const listening = async (over: Partial<TranscriptRow>) => {
      db.tables.messages = [];
      db.rawInsert('messages', {
        ...row({ content_type: 'audio', ...over }),
        conversation_id: 'c1',
      });
      return (await loadTranscript(db as unknown as SupabaseClient, 'c1'))
        .listening;
    };
    expect(await listening({})).toBe(true);
    // Written, tried in vain, not theirs, a photo, or too long ago.
    expect(await listening({ content_text: 'ciao' })).toBe(false);
    expect(await listening({ content_text: '' })).toBe(false);
    expect(await listening({ sender_type: 'agent' })).toBe(false);
    expect(await listening({ content_type: 'image' })).toBe(false);
    expect(await listening({ created_at: '2026-01-01T09:59:00Z' })).toBe(false);
  });

  it('returns the latest messages in order, and the last one the lead sent', async () => {
    const db = new FakeLeadDb({ accountId: 'a', ownerId: 'o' });
    const add = (minute: number, sender: string, text: string) =>
      db.rawInsert('messages', {
        ...row({ content_text: text, message_id: `wamid.${text}` }),
        sender_type: sender,
        conversation_id: 'c1',
        created_at: `2026-01-01T10:${String(minute).padStart(2, '0')}:00Z`,
      });
    add(3, 'bot', 'terzo');
    add(1, 'customer', 'primo');
    add(2, 'customer', 'secondo');

    const transcript = await loadTranscript(
      db as unknown as SupabaseClient,
      'c1'
    );

    expect(transcript.messages.map((m) => m.content)).toEqual([
      'primo',
      'secondo',
      'terzo',
    ]);
    expect(transcript.lastInboundId).toBe('wamid.secondo');
  });
});
