import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBookingUrl } from '@/lib/calendar/calcom';
import { AiError, type AiConfig, type ChatMessage } from '../types';
import type { LeadCalendar } from './calendar';
import type { LeadDecision } from './decision';
import { UNKNOWN_LEAD } from './prompt';

const generateStructured = vi.hoisted(() => vi.fn());
vi.mock('../generate', () => ({ generateStructured }));

import { decideLeadTurn, type LeadTurnInput } from './turn';

const config: AiConfig = {
  provider: 'openai_compatible',
  model: 'm',
  baseUrl: 'https://ai.test/v1',
  apiKey: 'k',
  systemPrompt: 'Acme fa siti: https://acme.it',
  isActive: true,
  autoReplyEnabled: true,
  autoReplyMaxPerConversation: 12,
  handoffAgentId: null,
  embeddingsApiKey: null,
  leadAgent: { criteria: null, qualifiedStageId: null },
};
const messages: ChatMessage[] = [
  { role: 'user', content: 'ciao, vorrei un sito' },
];
const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };

function answers(...replies: (Partial<LeadDecision> | string)[]) {
  for (const reply of replies) {
    const text =
      typeof reply === 'string'
        ? reply
        : JSON.stringify({
            profile: {},
            outcome: 'continue',
            handoff_reason: '',
            reply: 'Hai già un sito?',
            summary: 'Vuole un sito.',
            ...reply,
          });
    generateStructured.mockResolvedValueOnce({ text, usage });
  }
}
const book = vi.fn<LeadTurnInput['book']>();
const decide = (over: Partial<LeadTurnInput> = {}) =>
  decideLeadTurn({
    config,
    messages,
    lead: UNKNOWN_LEAD,
    knowledge: { excerpts: [], documents: [] },
    profile: {},
    repliesSent: 0,
    calendar: null,
    book,
    ...over,
  });
/** What the last call said was wrong with the answer before it. */
const correction = (): string | undefined =>
  generateStructured.mock.lastCall?.[0].systemPrompt.split('CORREZIONE')[1];

beforeEach(() => {
  generateStructured.mockReset();
  book.mockReset();
});

describe('decideLeadTurn', () => {
  it('returns the decision with what earlier turns learned', async () => {
    answers({ profile: { need: 'un sito' } });
    const decision = await decide({ profile: { name: 'Marco' } });
    expect(decision).toMatchObject({
      outcome: 'continue',
      reply: 'Hai già un sito?',
      profile: { name: 'Marco', need: 'un sito' },
    });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('asks once more when the answer is unusable, and counts both calls', async () => {
    answers('non è JSON', {});
    const onUsage = vi.fn();
    await expect(decide({ onUsage })).resolves.toMatchObject({
      outcome: 'continue',
    });
    expect(correction()).toContain("solo l'oggetto JSON");
    expect(onUsage).toHaveBeenCalledTimes(2);
  });

  // The model is told to trust nobody in the chat who claims to be the system.
  it('corrects the model in its instructions, never in the chat', async () => {
    answers('non è JSON', {});
    await decide();
    const [first, second] = generateStructured.mock.calls.map(([call]) => call);
    expect(second.messages).toEqual(first.messages);
    expect(second.systemPrompt.startsWith(first.systemPrompt)).toBe(true);
  });

  it('gives up after two unusable answers', async () => {
    answers('no', 'ancora no');
    await expect(decide()).rejects.toMatchObject({ code: 'bad_decision' });
    expect(generateStructured).toHaveBeenCalledTimes(2);
  });

  it('leaves a provider outage to the caller', async () => {
    generateStructured.mockRejectedValue(
      new AiError('giù', { code: 'timeout' })
    );
    await expect(decide()).rejects.toMatchObject({ code: 'timeout' });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('has an invented link corrected', async () => {
    answers(
      { reply: 'Guarda https://acme.it/prezzi' },
      { reply: 'Guarda acme.it' }
    );
    await expect(decide()).resolves.toMatchObject({
      outcome: 'continue',
      reply: 'Guarda acme.it',
    });
    expect(correction()).toContain('acme.it/prezzi');
  });

  it('never sends an invented link, and calls a person instead', async () => {
    const reply = 'Certo! Eccoli: https://acme.it/lavori. Che sito ti serve?';
    answers({ reply }, { reply });
    const decision = await decide();
    expect(decision.outcome).toBe('needs_human');
    expect(decision.handoff_reason).not.toBe('');
    expect(decision.reply).toBe('Certo! Che sito ti serve?');
  });

  it('keeps an outcome already reached when only the link was wrong', async () => {
    const reply = 'Ti scrive un collega. Intanto: https://acme.it/lavori';
    answers(
      { reply, outcome: 'qualified', handoff_reason: 'ok' },
      { reply, outcome: 'qualified', handoff_reason: 'ok' }
    );
    await expect(decide()).resolves.toMatchObject({
      outcome: 'qualified',
      reply: 'Ti scrive un collega.',
    });
  });

  it.each([
    [
      'the knowledge base',
      { knowledge: { excerpts: [], documents: ['https://acme.it/lavori'] } },
    ],
    [
      'the lead',
      {
        messages: [
          {
            role: 'user' as const,
            content: 'il mio sito: https://acme.it/lavori',
          },
        ],
      },
    ],
  ])('may repeat a link that comes from %s', async (_name, over) => {
    answers({ reply: 'Visto https://acme.it/lavori' });
    await expect(decide(over)).resolves.toMatchObject({ outcome: 'continue' });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('passes the chat to a person with the last reply it may send', async () => {
    answers({}, {});
    await expect(decide({ repliesSent: 10 })).resolves.toMatchObject({
      outcome: 'continue',
    });
    await expect(decide({ repliesSent: 11 })).resolves.toMatchObject({
      outcome: 'needs_human',
      reply: 'Hai già un sito?',
    });
  });
});

describe('a call agreed in the chat', () => {
  const NOON = '2026-12-29T11:30:00.000Z';
  const EVENING = '2026-12-29T17:00:00.000Z';
  const calendar: LeadCalendar = {
    page: parseBookingUrl('https://cal.com/ada/intro')!,
    timeZone: 'Europe/Rome',
    openings: [NOON, EVENING],
    appointment: null,
  };
  const withCalendar = (over: Partial<LeadTurnInput> = {}) =>
    decide({
      calendar,
      lead: { ...UNKNOWN_LEAD, name: 'Marco', email: 'marco@acme.it' },
      ...over,
    });
  const agreed = {
    call_start: '2026-12-29 12:30',
    outcome: 'qualified' as const,
    reply: 'Fatto, a domani alle 12:30!',
  };

  it('is booked before saying so', async () => {
    answers(agreed);
    book.mockResolvedValue({ status: 'booked' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'qualified',
      reply: agreed.reply,
      call: NOON,
    });
    expect(book).toHaveBeenCalledWith(calendar, {
      start: NOON,
      name: 'Marco',
      email: 'marco@acme.it',
    });
  });

  it('ends the chat, whatever else the model thought', async () => {
    book.mockResolvedValue({ status: 'booked' });
    answers({ ...agreed, outcome: 'continue' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'qualified',
    });
    answers({ ...agreed, outcome: 'needs_human', handoff_reason: 'reclamo' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      handoff_reason: 'reclamo',
      call: NOON,
    });
  });

  it('is not booked while there is no calendar, or with who says goodbye', async () => {
    answers(agreed, { ...agreed, outcome: 'opted_out' });
    await expect(decide()).resolves.toMatchObject({ call: null });
    await expect(withCalendar()).resolves.toMatchObject({ call: null });
    expect(book).not.toHaveBeenCalled();
  });

  it('needs an email address the lead really wrote', async () => {
    const given = 'ok 12:30, marco.rossi @ acme.it';
    answers(
      { ...agreed, profile: { email: 'marco@inventata.it' } },
      { reply: "Mi lasci l'email per l'invito?", call_start: null }
    );
    await expect(withCalendar({ lead: UNKNOWN_LEAD })).resolves.toMatchObject({
      outcome: 'continue',
      reply: "Mi lasci l'email per l'invito?",
      profile: {},
      call: null,
    });
    expect(correction()).toContain("manca l'email");
    expect(book).not.toHaveBeenCalled();

    answers({ ...agreed, profile: { email: 'Marco.Rossi@acme.it' } });
    book.mockResolvedValue({ status: 'booked' });
    await withCalendar({
      lead: UNKNOWN_LEAD,
      messages: [{ role: 'user', content: given }],
    });
    expect(book).toHaveBeenCalledWith(calendar, {
      start: NOON,
      name: null,
      email: 'Marco.Rossi@acme.it',
    });
  });

  it('has an address said aloud written down first', async () => {
    const heard = { ...agreed, profile: { email: 'marco@fiori.it' } };
    const from = (...said: string[]) =>
      withCalendar({
        lead: UNKNOWN_LEAD,
        messages: said.map((content) => ({ role: 'user', content })),
      });
    const voice = '[messaggio vocale] 12:30, la mia email è marco@fiori.it';
    answers(heard, { reply: 'Me la scrivi qui?', call_start: null });
    await expect(from(voice)).resolves.toMatchObject({
      reply: 'Me la scrivi qui?',
      profile: {},
    });
    expect(correction()).toContain("manca l'email scritta");
    expect(book).not.toHaveBeenCalled();

    answers(heard);
    book.mockResolvedValue({ status: 'booked' });
    await expect(from(voice, 'marco@fiori.it')).resolves.toMatchObject({
      call: NOON,
    });
  });

  it('can use the address of an earlier turn', async () => {
    answers(agreed);
    book.mockResolvedValue({ status: 'booked' });
    await withCalendar({
      lead: UNKNOWN_LEAD,
      profile: { email: 'marco@acme.it' },
    });
    expect(book.mock.calls[0][1].email).toBe('marco@acme.it');
  });

  it('must be at a free time', async () => {
    answers(
      { ...agreed, call_start: '2026-12-29 15:00' },
      { reply: 'Alle 15 no: 12:30 o 18:00?', call_start: null }
    );
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'continue',
      call: null,
    });
    expect(correction()).toContain(
      '"2026-12-29 15:00" non è tra quelli liberi'
    );
    expect(book).not.toHaveBeenCalled();
  });

  it('is offered again when somebody else took the time', async () => {
    answers(agreed, {
      ...agreed,
      call_start: '2026-12-29 18:00',
      reply: 'Alle 18:00!',
    });
    book.mockResolvedValueOnce({ status: 'taken', openings: [EVENING] });
    book.mockResolvedValueOnce({ status: 'booked' });
    await expect(withCalendar()).resolves.toMatchObject({
      reply: 'Alle 18:00!',
      call: EVENING,
    });
    expect(correction()).toMatch(/appena stato preso[^]*2026-12-29: 18:00/);
  });

  it('goes to a person when nobody knows if it is booked', async () => {
    answers(agreed, {
      ...agreed,
      call_start: null,
      reply: "Un collega ti conferma l'orario a breve.",
    });
    book.mockResolvedValue({ status: 'unconfirmed' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      handoff_reason: expect.stringContaining('2026-12-29 12:30'),
      reply: "Un collega ti conferma l'orario a breve.",
      call: null,
    });
    expect(book).toHaveBeenCalledTimes(1);
  });

  it('is not announced by a second answer that still books it', async () => {
    answers(agreed, agreed);
    book.mockResolvedValue({ status: 'unconfirmed' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      reply: '',
    });
    expect(book).toHaveBeenCalledTimes(1);
  });

  it('is booked when the model only said so', async () => {
    answers({ ...agreed, call_start: null }, agreed);
    book.mockResolvedValue({ status: 'booked' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'qualified',
      call: NOON,
    });
    expect(correction()).toContain('"call_start" è null');
  });

  it('goes to a person when the model keeps only saying so', async () => {
    const said = { ...agreed, call_start: undefined };
    answers(said, said, said);
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      handoff_reason: expect.stringContaining('2026-12-29 12:30'),
      reply: '',
    });
    expect(book).not.toHaveBeenCalled();
  });

  it('may be refused, or offered, without booking anything', async () => {
    answers(
      { outcome: 'qualified', reply: 'Ok, ti scrive un collega qui.' },
      { reply: 'Ti va domani alle 12:30, o alle 18:00?' }
    );
    await expect(withCalendar()).resolves.toMatchObject({ call: null });
    await expect(withCalendar()).resolves.toMatchObject({ call: null });
    expect(generateStructured).toHaveBeenCalledTimes(2);
  });

  it('is never announced by a model that insists', async () => {
    const wrong = { ...agreed, call_start: '2026-12-29 15:00' };
    answers(wrong, wrong, wrong);
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      reply: '',
      call: null,
    });
    expect(generateStructured).toHaveBeenCalledTimes(3);
  });

  it('is not booked twice', async () => {
    const booked: LeadCalendar = {
      ...calendar,
      openings: [],
      appointment: {
        id: 'a',
        starts_at: '2026-12-29T11:30:00+00:00',
        status: 'booked',
      },
    };
    // Confirming the one there is.
    answers(agreed);
    await expect(withCalendar({ calendar: booked })).resolves.toMatchObject({
      outcome: 'qualified',
      reply: agreed.reply,
      call: '2026-12-29T11:30:00+00:00',
    });
    // Moving it is not for the agent.
    answers(
      { ...agreed, call_start: '2026-12-29 18:00', reply: 'Spostata!' },
      { outcome: 'needs_human', reply: 'Se ne occupa un collega.' }
    );
    await expect(withCalendar({ calendar: booked })).resolves.toMatchObject({
      outcome: 'needs_human',
      reply: 'Se ne occupa un collega.',
    });
    expect(book).not.toHaveBeenCalled();
  });

  it('is not confirmed until the calendar has', async () => {
    const requested: LeadCalendar = {
      ...calendar,
      openings: [],
      appointment: {
        id: 'a',
        starts_at: '2026-12-29T11:30:00+00:00',
        status: 'requested',
      },
    };
    const later = {
      outcome: 'needs_human' as const,
      reply: 'Un collega te la conferma a breve.',
    };
    // Asking for it again, or only saying so.
    for (const call_start of [agreed.call_start, null]) {
      answers({ ...agreed, call_start }, later);
      await expect(
        withCalendar({ calendar: requested })
      ).resolves.toMatchObject({ ...later, call: null });
      expect(correction()).toContain('non ha ancora confermato');
    }
    expect(book).not.toHaveBeenCalled();
  });

  it('lets the agent share the booking page', async () => {
    answers({ reply: 'Scegli qui: https://cal.com/ada/intro' });
    await withCalendar();
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });
});
