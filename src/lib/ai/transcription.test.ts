import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: vi.fn(), pinnedFetch: vi.fn() }));
vi.mock('@/lib/webhooks/pinned-fetch', () => ({
  pinnedFetch: h.pinnedFetch,
  isBlockedDestinationError: () => false,
}));

import { silence, transcribe } from './transcription';
import type { AiConfig } from './types';

const audio = {
  data: Uint8Array.from([79, 103, 103, 83]),
  mimeType: 'audio/ogg; codecs=opus',
};
const config = (over: Partial<AiConfig> = {}) => ({
  provider: 'openai' as const,
  baseUrl: null,
  apiKey: 'chat-key',
  embeddingsApiKey: null,
  transcriptionModel: 'gpt-transcribe',
  ...over,
});

/** The last request, with its form read back as a server would. */
async function sent(mock = h.fetch) {
  const [url, init] = mock.mock.lastCall!;
  const form = await new Response(init.body, {
    headers: init.headers,
  }).formData();
  return {
    url,
    key: init.headers.Authorization,
    model: form.get('model'),
    file: form.get('file') as File,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', h.fetch);
  h.fetch.mockReset();
  h.pinnedFetch.mockReset();
  h.fetch.mockResolvedValue(Response.json({ text: ' Vorrei un sito. ' }));
});
afterEach(() => vi.unstubAllGlobals());

describe('transcribe', () => {
  it('sends the recording to OpenAI under a name it can read the format from', async () => {
    await expect(transcribe(config(), audio)).resolves.toBe('Vorrei un sito.');
    const { file, ...request } = await sent();
    expect(request).toEqual({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      key: 'Bearer chat-key',
      model: 'gpt-transcribe',
    });
    expect(file).toMatchObject({ name: 'audio.ogg', type: 'audio/ogg' });
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(audio.data);
  });

  it('uses the extra OpenAI key when the assistant runs elsewhere', async () => {
    await transcribe(
      config({ provider: 'anthropic', embeddingsApiKey: 'openai-key' }),
      audio
    );
    expect(await sent()).toMatchObject({
      url: 'https://api.openai.com/v1/audio/transcriptions',
      key: 'Bearer openai-key',
    });
  });

  it('asks a compatible provider at its own address', async () => {
    h.pinnedFetch.mockResolvedValue(Response.json({ text: 'Ciao' }));
    const compatible = config({
      provider: 'openai_compatible',
      baseUrl: 'https://8.8.8.8/openai/v1/chat/completions',
      transcriptionModel: 'whisper-large-v3-turbo',
    });
    await expect(transcribe(compatible, audio)).resolves.toBe('Ciao');
    expect(await sent(h.pinnedFetch)).toMatchObject({
      url: 'https://8.8.8.8/openai/v1/audio/transcriptions',
      key: 'Bearer chat-key',
      model: 'whisper-large-v3-turbo',
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('sends nothing without a service that takes audio, or a model', async () => {
    for (const over of [
      { provider: 'anthropic' as const },
      { transcriptionModel: null },
    ]) {
      await expect(transcribe(config(over), audio)).rejects.toMatchObject({
        code: 'not_configured',
      });
    }
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('is empty when nobody speaks', async () => {
    for (const text of ['', ' ', '...', '♪']) {
      h.fetch.mockResolvedValue(Response.json({ text }));
      await expect(transcribe(config(), audio)).resolves.toBe('');
    }
  });

  it('tells a refused key, a server without a text and no answer apart', async () => {
    h.fetch.mockResolvedValue(
      Response.json({ error: { message: 'Bad key' } }, { status: 401 })
    );
    await expect(transcribe(config(), audio)).rejects.toMatchObject({
      code: 'invalid_key',
      message: expect.stringContaining('Bad key'),
    });
    h.fetch.mockResolvedValue(new Response('<html>'));
    await expect(transcribe(config(), audio)).rejects.toMatchObject({
      code: 'empty_response',
    });
    h.fetch.mockRejectedValue(new DOMException('', 'TimeoutError'));
    await expect(transcribe(config(), audio)).rejects.toMatchObject({
      code: 'timeout',
    });
  });
});

describe('silence', () => {
  it('is a WAV file of one second', () => {
    const { data, mimeType } = silence();
    const view = new DataView(data.buffer);
    const ascii = (at: number) =>
      String.fromCharCode(...data.subarray(at, at + 4));
    expect(mimeType).toBe('audio/wav');
    expect([ascii(0), ascii(8), ascii(36)]).toEqual(['RIFF', 'WAVE', 'data']);
    expect(view.getUint32(4, true)).toBe(data.length - 8);
    const bytesPerSecond = view.getUint32(28, true);
    expect(view.getUint32(40, true)).toBe(bytesPerSecond);
    expect(data.length).toBe(44 + bytesPerSecond);
  });
});
