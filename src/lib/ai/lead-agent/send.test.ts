import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { MediaAccessError } from '@/lib/storage/media-access';
import { MetaApiError } from '@/lib/whatsapp/meta-api';

const h = vi.hoisted(() => ({
  sendTextMessage: vi.fn(),
  sendMediaMessage: vi.fn(),
  sendTemplateMessage: vi.fn(),
  persistBotMessage: vi.fn(),
  resolveEngineRecipient: vi.fn(),
}));
vi.mock('@/lib/whatsapp/meta-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTextMessage: h.sendTextMessage,
  sendMediaMessage: h.sendMediaMessage,
  sendTemplateMessage: h.sendTemplateMessage,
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

import type { LeadMessage } from './messages';
import { sendLeadMessage, sendLeadTemplate, toTemplateMessage } from './send';

const db = {} as SupabaseClient;
const send = (text = 'Ciao!', media?: LeadMessage['media']) =>
  sendLeadMessage(db, {
    accountId: 'a',
    conversationId: 'c',
    contactId: 'ct',
    message: { text, media },
  });
const network = (code?: string) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: code ? { code } : undefined,
  });

beforeEach(() => {
  h.sendTextMessage.mockReset().mockResolvedValue({ messageId: 'wamid.1' });
  h.sendMediaMessage.mockReset().mockResolvedValue({ messageId: 'wamid.3' });
  h.sendTemplateMessage.mockReset().mockResolvedValue({ messageId: 'wamid.2' });
  h.persistBotMessage.mockReset().mockResolvedValue(undefined);
  h.resolveEngineRecipient.mockReset().mockResolvedValue({
    contact: { id: 'ct', phone: '393331234567', wa_user_id: null },
    sendTarget: { target: '393331234567', isPhone: true },
  });
});

describe('sendLeadMessage', () => {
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
    ['https://acme.it/lavori', true],
    ['guarda acme.it', false], // WhatsApp shows no preview without a scheme
  ])('asks for the preview of the link in %s: %s', async (text, previewUrl) => {
    await send(text);
    expect(h.sendTextMessage.mock.calls[0][0].previewUrl).toBe(previewUrl);
  });

  it.each([
    ['document', 'Listino', 'listino.pdf', { filename: 'Listino.pdf' }],
    ['document', 'Listino.PDF', 'listino.pdf', { filename: 'Listino.PDF' }],
    ['image', 'Il negozio', 'foto.png', { caption: 'Il negozio' }],
  ] as const)(
    'sends a file with its name: %s %s',
    async (kind, title, object, shown) => {
      const url = `/api/media/flow-media/account-a/1700000000000-${object}`;
      await send(title, { kind, url });
      expect(h.sendMediaMessage).toHaveBeenCalledWith({
        phoneNumberId: 'pn',
        accessToken: 'tok',
        to: '393331234567',
        accountId: 'a',
        kind,
        link: url,
        ...shown,
      });
      expect(h.sendTextMessage).not.toHaveBeenCalled();
      expect(h.persistBotMessage.mock.calls[0][1]).toMatchObject({
        row: { content_type: kind, content_text: title, media_url: url },
        lastMessageText: title,
      });
    }
  );

  it.each([
    ['a file that cannot be handed over', new MediaAccessError('x'), 'retry'],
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

  it('does not report a delivered message as failed when only recording it fails', async () => {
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

describe('sendLeadTemplate', () => {
  const templates = new FakeLeadDb({ accountId: 'a', ownerId: 'o' });
  const row = {
    id: 't1',
    user_id: 'o',
    account_id: 'a',
    name: 'ci_sei',
    language: 'it',
    category: 'Utility',
    body_text: 'Ciao {{1}}, ti va {{2}}?',
    header_type: 'image',
    header_media_url: 'https://cdn.example.com/a.png',
  };
  const sendTemplate = (step = {}) =>
    sendLeadTemplate(templates as unknown as SupabaseClient, {
      accountId: 'a',
      conversationId: 'c',
      contactId: 'ct',
      template: 'ci_sei',
      language: 'it',
      variables: { '1': '{{ contact.first_name }}', '2': 'una chiamata' },
      ...step,
    });

  beforeEach(() => {
    templates.tables.message_templates = [{ ...row }];
    templates.tables.contacts = [
      { id: 'ct', account_id: 'a', name: 'MARIA ROSSI', phone: '39333' },
    ];
  });

  it('fills the template in and records what the lead reads', async () => {
    await sendTemplate();
    expect(h.resolveEngineRecipient.mock.calls[0][1]).toMatchObject({
      template: { category: 'Utility' },
    });
    expect(h.sendTemplateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '393331234567',
        templateName: 'ci_sei',
        language: 'it',
        params: ['Maria', 'una chiamata'],
      })
    );
    const text = 'Ciao Maria, ti va una chiamata?';
    expect(h.persistBotMessage.mock.calls[0][1]).toMatchObject({
      lastMessageText: text,
      row: {
        content_type: 'template',
        content_text: text,
        template_name: 'ci_sei',
        media_url: 'https://cdn.example.com/a.png',
        message_id: 'wamid.2',
      },
    });
  });

  it.each([
    ['is gone', () => (templates.tables.message_templates = []), {}],
    ['now has another variable', () => {}, { variables: { '1': 'Maria' } }],
    [
      'lost its picture',
      () =>
        (templates.tables.message_templates = [
          { ...row, header_media_url: null },
        ]),
      {},
    ],
  ])(
    'does not bother Meta when the template %s',
    async (_name, change, step) => {
      change();
      const error = await sendTemplate(step).catch((err) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).not.toBe('LeadSendError');
      expect(h.sendTemplateMessage).not.toHaveBeenCalled();
    }
  );

  it('may be a message of the agent, which says now what will be read', async () => {
    const client = templates as unknown as SupabaseClient;
    const lead = { accountId: 'a', contactId: 'ct' };
    const chosen = { template: 'ci_sei', language: 'it' };
    const message = await toTemplateMessage(client, {
      ...lead,
      ...chosen,
      variables: { '1': '{{ contact.first_name }}', '2': 'una chiamata' },
    });
    expect(message).toEqual({
      text: 'Ciao Maria, ti va una chiamata?',
      template: { ...chosen, variables: { '1': 'Maria', '2': 'una chiamata' } },
    });

    // Tried again after a while, it is still the same one.
    templates.tables.contacts[0].name = 'PAOLA';
    await sendLeadMessage(client, { ...lead, conversationId: 'c', message });
    expect(h.sendTemplateMessage.mock.calls[0][0]).toMatchObject({
      templateName: 'ci_sei',
      params: ['Maria', 'una chiamata'],
    });
    expect(h.persistBotMessage.mock.calls[0][1]).toMatchObject({
      row: { content_type: 'template', content_text: message.text },
    });
    expect(h.sendTextMessage).not.toHaveBeenCalled();
  });

  it('knows nothing left when the picture could not be read', async () => {
    h.sendTemplateMessage.mockRejectedValue(new MediaAccessError('storage'));
    await expect(sendTemplate()).rejects.toMatchObject({ failure: 'retry' });
  });
});
