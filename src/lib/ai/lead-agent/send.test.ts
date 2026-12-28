import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MetaApiError } from '@/lib/whatsapp/meta-api';

const h = vi.hoisted(() => ({
  sendTextMessage: vi.fn(),
  persistBotMessage: vi.fn(),
  resolveEngineRecipient: vi.fn(),
}));
vi.mock('@/lib/whatsapp/meta-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTextMessage: h.sendTextMessage,
}));
vi.mock('@/lib/flows/meta-send', () => ({
  loadAccountMetaCredentials: async () => ({
    phoneNumberId: 'pn',
    accessToken: 'tok',
  }),
}));
vi.mock('@/lib/whatsapp/engine-send', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveEngineRecipient: h.resolveEngineRecipient,
  persistBotMessage: h.persistBotMessage,
}));

import { sendLeadReply } from './send';

const db = {} as SupabaseClient;
const send = () =>
  sendLeadReply(db, {
    accountId: 'a',
    conversationId: 'c',
    contactId: 'ct',
    text: 'Ciao!',
  });
const network = (code?: string) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: code ? { code } : undefined,
  });

beforeEach(() => {
  h.sendTextMessage.mockReset().mockResolvedValue({ messageId: 'wamid.1' });
  h.persistBotMessage.mockReset().mockResolvedValue(undefined);
  h.resolveEngineRecipient.mockReset().mockResolvedValue({
    contact: { id: 'ct', phone: '393331234567', wa_user_id: null },
    sendTarget: { target: '393331234567', isPhone: true },
  });
});

describe('sendLeadReply', () => {
  it('sends the text and records it as written by the AI', async () => {
    await send();
    expect(h.sendTextMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '393331234567',
        text: 'Ciao!',
        accessToken: 'tok',
      })
    );
    expect(h.persistBotMessage.mock.calls[0][1]).toMatchObject({
      conversationId: 'c',
      row: { content_text: 'Ciao!', message_id: 'wamid.1', ai_generated: true },
    });
  });

  it.each([
    ['a Meta outage', new MetaApiError('x', { httpStatus: 503 }), 'retry'],
    [
      'an internal error Meta explains',
      new MetaApiError('x', { httpStatus: 500, code: 1 }),
      'retry',
    ],
    [
      'a gateway that stopped waiting for Meta',
      new MetaApiError('x', { httpStatus: 504 }),
      'uncertain',
    ],
    [
      'a rate limit',
      new MetaApiError('x', { httpStatus: 400, code: 130429 }),
      'retry',
    ],
    ['no connection', network('ECONNREFUSED'), 'retry'],
    [
      'a closed 24-hour window',
      new MetaApiError('x', { httpStatus: 400, code: 131047 }),
      'refused',
    ],
    [
      'an expired token',
      new MetaApiError('x', { httpStatus: 401, code: 190 }),
      'refused',
    ],
    ['a connection cut halfway', network('UND_ERR_SOCKET'), 'uncertain'],
    ['an answer without a message id', new TypeError('undefined'), 'uncertain'],
  ])('tells what may be done after %s', async (_name, error, failure) => {
    h.sendTextMessage.mockRejectedValue(error);
    await expect(send()).rejects.toMatchObject({
      name: 'LeadSendError',
      failure,
    });
    expect(h.persistBotMessage).not.toHaveBeenCalled();
  });

  it('does not report a delivered reply as failed when only recording it fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.persistBotMessage.mockRejectedValue(new Error('db'));
    await expect(send()).resolves.toBeUndefined();
    log.mockRestore();
  });

  it('leaves problems found before sending as they are', async () => {
    h.resolveEngineRecipient.mockRejectedValue(new Error('no contact'));
    await expect(send()).rejects.toThrow('no contact');
    expect(h.sendTextMessage).not.toHaveBeenCalled();
  });
});
