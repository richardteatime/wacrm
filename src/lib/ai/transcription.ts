import { getT } from '@/lib/i18n/translate';
import { extensionForMime } from '@/lib/media/filename';
import { transcriptionService } from './defaults';
import {
  openAiCompatibleUrl,
  postOpenAiCompatible,
} from './providers/openai-compatible';
import { providerHttpError, toNetworkError } from './providers/shared';
import { AiError, type AiConfig } from './types';

// Voice notes to text, on OpenAI or on a provider with the same endpoint.

const OPENAI_TRANSCRIPTIONS_URL =
  'https://api.openai.com/v1/audio/transcriptions';

/** What OpenAI takes. WhatsApp stops at 16 MB. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** Longer than for an answer: a voice note can last several minutes. */
const TIMEOUT_MS = 60_000;

export interface Audio {
  data: Uint8Array;
  mimeType: string;
}

/** The text of a recording, empty when nobody speaks. Throws `AiError`. */
export async function transcribe(
  config: Pick<
    AiConfig,
    | 'provider'
    | 'baseUrl'
    | 'apiKey'
    | 'embeddingsApiKey'
    | 'transcriptionModel'
  >,
  audio: Audio
): Promise<string> {
  const { transcriptionModel: model, embeddingsApiKey: openAiKey } = config;
  const service = transcriptionService(config.provider, Boolean(openAiKey));
  if (!model || !service) {
    throw new AiError('No transcription service', { code: 'not_configured' });
  }

  const form = new FormData();
  form.append('model', model);
  // Servers tell the format from the extension of the name.
  form.append(
    'file',
    new Blob([Uint8Array.from(audio.data)], {
      type: audio.mimeType.split(';')[0],
    }),
    `audio.${extensionForMime(audio.mimeType)}`
  );
  // Encoded here, because the fetch for custom servers is not the global one
  // and does not know its FormData.
  const encoded = new Response(form);
  const request = {
    headers: { 'Content-Type': encoded.headers.get('content-type')! },
    body: new Uint8Array(await encoded.arrayBuffer()),
    timeoutMs: TIMEOUT_MS,
  };

  const name = service === 'openai' ? 'OpenAI' : 'OpenAI-compatible provider';
  let res: Response;
  if (service === 'openai') {
    const key = config.provider === 'openai' ? config.apiKey : openAiKey!;
    try {
      res = await fetch(OPENAI_TRANSCRIPTIONS_URL, {
        method: 'POST',
        headers: { ...request.headers, Authorization: `Bearer ${key}` },
        body: request.body,
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (err) {
      throw toNetworkError(err);
    }
  } else {
    res = await postOpenAiCompatible(
      openAiCompatibleUrl(config.baseUrl ?? '', '/audio/transcriptions'),
      { ...request, apiKey: config.apiKey }
    );
  }
  if (!res.ok) throw await providerHttpError(name, res);

  const data = (await res.json().catch(() => null)) as {
    text?: unknown;
  } | null;
  if (typeof data?.text !== 'string') {
    throw new AiError(
      getT('LibErrors')('ai.emptyResponse', { provider: name }),
      {
        code: 'empty_response',
      }
    );
  }
  // "..." is how some models write silence.
  return /[\p{L}\p{N}]/u.test(data.text) ? data.text.trim() : '';
}

/** One second of silence, to try a key and a model without a recording. */
export function silence(): Audio {
  const rate = 16_000;
  const samples = new Uint8Array(rate * 2);
  const header = new DataView(new ArrayBuffer(44));
  const ascii = (at: number, text: string) =>
    [...text].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  header.setUint32(4, 36 + samples.length, true);
  ascii(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // mono
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  ascii(36, 'data');
  header.setUint32(40, samples.length, true);
  const data = new Uint8Array(44 + samples.length);
  data.set(new Uint8Array(header.buffer));
  return { data, mimeType: 'audio/wav' };
}
