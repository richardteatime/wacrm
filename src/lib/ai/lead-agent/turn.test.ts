import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseBookingUrl } from '@/lib/calendar/calcom';
import { AiError, type AiConfig, type ChatMessage } from '../types';
import type { LeadCalendar } from './calendar';
import type { LeadDecision } from './decision';
import { UNKNOWN_LEAD } from './prompt';

const generateStructured = vi.hoisted(() => vi.fn());
vi.mock('../generate', () => ({ generateStructured }));

import { decideLeadTurn, decideNudge, type LeadTurnInput } from './turn';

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
  leadAgent: {
    criteria: null,
    qualifiedStageId: null,
    materials: [],
    nudgeHours: [],
    missedCallTemplate: null,
  },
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
            messages: ['Hai già un sito?'],
            summary: 'Vuole un sito.',
            ...reply,
          });
    generateStructured.mockResolvedValueOnce({ text, usage });
  }
}
/** The same words, as the model writes them and as they go out. */
const says = (...messages: string[]) => ({ messages });
const sends = (...texts: string[]) => ({
  messages: texts.map((text) => ({ text })),
});
const situation = {
  config,
  messages,
  lead: UNKNOWN_LEAD,
  knowledge: { excerpts: [], documents: [] },
  profile: {},
  repliesSent: 0,
  calendar: null,
};
const book = vi.fn<LeadTurnInput['book']>();
const decide = (over: Partial<LeadTurnInput> = {}) =>
  decideLeadTurn({ ...situation, book, ...over });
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
      ...sends('Hai già un sito?'),
      outcome: 'continue',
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

  describe('with something to show', () => {
    const PRICES = '/api/media/flow-media/account-a/1-listino.pdf';
    const SITES = 'https://acme.it/ristoranti';
    const showing: AiConfig = {
      ...config,
      leadAgent: {
        ...config.leadAgent!,
        materials: [
          { kind: 'link', title: 'Siti', when: 'ristoranti', url: SITES },
          { kind: 'document', title: 'Listino', when: 'prezzi', url: PRICES },
        ],
      },
    };

    it('sends the material it picked after the messages', async () => {
      answers(
        { ...says('bello!', 'guarda questi due'), material: 'M1' },
        { ...says('ti mando il listino'), material: 'M2' }
      );
      await expect(decide({ config: showing })).resolves.toMatchObject(
        sends('bello', 'guarda questi due', SITES)
      );
      const { messages } = await decide({ config: showing });
      expect(messages).toEqual([
        { text: 'ti mando il listino' },
        { text: 'Listino', media: { kind: 'document', url: PRICES } },
      ]);
    });

    it('sends a link once, even if it wrote it too', async () => {
      answers({ ...says('guarda', SITES), material: 'M1' });
      await expect(decide({ config: showing })).resolves.toMatchObject(
        sends('guarda', SITES)
      );
    });

    it('is told what the lead has got already', async () => {
      const sent = ['guarda questi due', SITES].map((content) => ({
        role: 'assistant' as const,
        content,
      }));
      answers({});
      await decide({ config: showing, messages: [...messages, ...sent] });
      expect(generateStructured.mock.lastCall?.[0].systemPrompt).toContain(
        'Materiali già inviati: M1\n'
      );
    });

    it('has one that is not there corrected, or leaves it to a person', async () => {
      const wrong = { ...says('ti mando il video'), material: 'M9' };
      answers(wrong, says('il video te lo manda un collega'));
      await expect(decide({ config: showing })).resolves.toMatchObject({
        ...sends('il video te lo manda un collega'),
        outcome: 'continue',
      });
      expect(correction()).toContain('M9');

      answers(wrong, wrong);
      await expect(decide({ config: showing })).resolves.toMatchObject({
        ...sends('ti mando il video'),
        outcome: 'needs_human',
      });
    });
  });

  it('has an invented link corrected', async () => {
    answers(
      says('Guarda qui', 'https://acme.it/prezzi'),
      says('Guarda acme.it')
    );
    await expect(decide()).resolves.toMatchObject({
      ...sends('Guarda acme.it'),
      outcome: 'continue',
    });
    expect(correction()).toContain('acme.it/prezzi');
  });

  it('never sends an invented link, and calls a person instead', async () => {
    const invented = says(
      'Certo. Eccoli: https://acme.it/lavori. Belli, no?',
      'https://acme.it/lavori',
      'Che sito ti serve?'
    );
    answers(invented, invented);
    const decision = await decide();
    expect(decision).toMatchObject(
      sends('Certo\nBelli, no?', 'Che sito ti serve?')
    );
    expect(decision.outcome).toBe('needs_human');
    expect(decision.handoff_reason).not.toBe('');
  });

  it('keeps an outcome already reached when only the link was wrong', async () => {
    const closing = {
      ...says('Ti scrive un collega. Intanto: https://acme.it/lavori'),
      outcome: 'qualified' as const,
      handoff_reason: 'ok',
    };
    answers(closing, closing);
    await expect(decide()).resolves.toMatchObject({
      ...sends('Ti scrive un collega'),
      outcome: 'qualified',
    });
  });

  it('has an invented figure corrected', async () => {
    answers(
      says('Un sito costa 990 €', 'Lo vedi su acme.it/x'),
      says('Il prezzo te lo dice un collega')
    );
    await expect(decide()).resolves.toMatchObject({
      ...sends('Il prezzo te lo dice un collega'),
      outcome: 'continue',
    });
    // Whatever else was wrong is said at once: there is no third try.
    expect(correction()).toContain('990 €');
    expect(correction()).toContain('acme.it/x');
  });

  it('never sends an invented figure', async () => {
    const invented = says(
      'Certo. Un sito costa 990 €. Ne hai già uno?',
      'Da noi 990 €.'
    );
    answers(invented, invented);
    await expect(decide()).resolves.toMatchObject({
      ...sends('Certo\nNe hai già uno?'),
      outcome: 'continue',
    });

    const nothingElse = says('Un sito costa 990 €.');
    answers(nothingElse, nothingElse);
    await expect(decide()).resolves.toMatchObject({
      messages: [],
      outcome: 'needs_human',
    });
  });

  it('never passes for a person', async () => {
    const posing = says('sono Marco, no, scherzo', 'Hai già un sito?');
    answers(posing, says('ti scrivo per conto di Acme'));
    await expect(decide()).resolves.toMatchObject(
      sends('ti scrivo per conto di Acme')
    );
    expect(correction()).toContain('non hai un nome');

    answers(posing, posing);
    await expect(decide()).resolves.toMatchObject({
      ...sends('Hai già un sito?'),
      outcome: 'continue',
    });
  });

  it('says what it is only to those who ask, if the company wants it so', async () => {
    const systemPrompt = 'Acme. Non dire mai che sei un assistente o un bot.';
    const quiet = { config: { ...config, systemPrompt } };
    const telling = says("sono l'assistente virtuale di Acme");
    answers(telling, says('ti scrivo per conto di Acme'));
    await expect(decide(quiet)).resolves.toMatchObject(
      sends('ti scrivo per conto di Acme')
    );
    expect(correction()).toContain("non te l'ha chiesto");

    // Told to think twice it says so again: they asked in words we miss.
    answers(telling, telling);
    await expect(decide(quiet)).resolves.toMatchObject(
      sends("sono l'assistente virtuale di Acme")
    );

    generateStructured.mockClear();
    answers(telling);
    const asked: ChatMessage[] = [{ role: 'user', content: 'sei un bot?' }];
    await decide({ ...quiet, messages: asked });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('answers those who ask whether it is a person', async () => {
    const asked: ChatMessage[] = [{ role: 'user', content: 'sei un bot?' }];
    answers(says('no no, dimmi pure'), says('sì, sono un agente AI'));
    await expect(decide({ messages: asked })).resolves.toMatchObject(
      sends('sì, sono un agente AI')
    );
    expect(correction()).toContain('rispondi subito');
  });

  it('may repeat the figures it was given', async () => {
    answers(says('Con 990 euro, dici?'));
    await decide({
      messages: [{ role: 'user', content: 'posso spendere 990€' }],
    });
    answers(says('Un sito parte da 1.500 €'));
    await decide({ config: { ...config, systemPrompt: 'Siti da 1500 euro' } });
    expect(generateStructured).toHaveBeenCalledTimes(2);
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
    answers(says('Visto https://acme.it/lavori'));
    await expect(decide(over)).resolves.toMatchObject({ outcome: 'continue' });
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it('passes the chat to a person with the last reply it may send', async () => {
    answers({}, {});
    await expect(decide({ repliesSent: 10 })).resolves.toMatchObject({
      outcome: 'continue',
    });
    await expect(decide({ repliesSent: 11 })).resolves.toMatchObject({
      ...sends('Hai già un sito?'),
      outcome: 'needs_human',
    });
  });
});

describe('decideNudge', () => {
  const SITES = 'https://acme.it/ristoranti';
  const BARS = 'https://acme.it/bar';
  const showing: AiConfig = {
    ...config,
    leadAgent: {
      ...config.leadAgent!,
      materials: [
        { kind: 'link', title: 'Siti', when: 'ristoranti', url: SITES },
        { kind: 'link', title: 'Bar', when: 'bar', url: BARS },
      ],
    },
  };
  /** They were shown the first material, and then nothing. */
  const quiet: ChatMessage[] = [
    ...messages,
    { role: 'assistant', content: 'guarda questi due' },
    { role: 'assistant', content: SITES },
  ];
  const nudge = () =>
    decideNudge(
      { ...situation, config: showing, messages: quiet },
      { hours: 3, nth: 1 }
    );

  it('says something new, and shows it', async () => {
    answers({ ...says('ho ripensato al tuo bar'), material: 'M2' });
    await expect(nudge()).resolves.toEqual([
      { text: 'ho ripensato al tuo bar' },
      { text: BARS },
    ]);
    const [{ systemPrompt, messages }] = generateStructured.mock.lastCall!;
    expect(systemPrompt).toContain('ADESSO SCRIVI TU PER PRIMO');
    expect(messages.at(-1).content).toBe('(la persona non ha ancora risposto)');
  });

  it.each([
    ['has nothing to say', says()],
    ['shows something without a word', { ...says(), material: 'M2' }],
    [
      'would close the chat',
      { ...says('allora ti saluto'), outcome: 'not_qualified' as const },
    ],
  ])('stays silent when it %s', async (_name, answer) => {
    answers(answer);
    await expect(nudge()).resolves.toEqual([]);
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'shows what they have seen',
      { ...says('guarda'), material: 'M1' },
      "M1 l'ha già ricevuto",
    ],
    ['invents a link', says('guarda https://acme.it/x'), 'acme.it/x'],
  ])(
    'is corrected once when it %s, then stays silent',
    async (_name, wrong, why) => {
      answers(wrong, says('il preventivo te lo preparo in giornata'));
      await expect(nudge()).resolves.toHaveLength(1);
      expect(correction()).toContain(why);

      answers(wrong, wrong);
      await expect(nudge()).resolves.toEqual([]);
    }
  );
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
    // The time may well be in the second message.
    ...says('Fatto', 'A domani alle 12:30, ti arriva l’invito'),
  };

  it('is booked before saying so', async () => {
    answers(agreed);
    book.mockResolvedValue({ status: 'booked' });
    await expect(withCalendar()).resolves.toMatchObject({
      ...sends(...agreed.messages),
      outcome: 'qualified',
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
      { ...says("Mi lasci l'email per l'invito?"), call_start: null }
    );
    await expect(withCalendar({ lead: UNKNOWN_LEAD })).resolves.toMatchObject({
      ...sends("Mi lasci l'email per l'invito?"),
      outcome: 'continue',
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
    answers(heard, { ...says('Me la scrivi qui?'), call_start: null });
    await expect(from(voice)).resolves.toMatchObject({
      ...sends('Me la scrivi qui?'),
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
      { ...says('Alle 15 no: 12:30 o 18:00?'), call_start: null }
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
      ...says('Alle 18:00'),
      call_start: '2026-12-29 18:00',
    });
    book.mockResolvedValueOnce({ status: 'taken', openings: [EVENING] });
    book.mockResolvedValueOnce({ status: 'booked' });
    await expect(withCalendar()).resolves.toMatchObject({
      ...sends('Alle 18:00'),
      call: EVENING,
    });
    expect(correction()).toMatch(/appena stato preso[^]*2026-12-29: 18:00/);
  });

  it('goes to a person when nobody knows if it is booked', async () => {
    answers(agreed, {
      ...agreed,
      ...says("Un collega ti conferma l'orario a breve"),
      call_start: null,
    });
    book.mockResolvedValue({ status: 'unconfirmed' });
    await expect(withCalendar()).resolves.toMatchObject({
      ...sends("Un collega ti conferma l'orario a breve"),
      outcome: 'needs_human',
      handoff_reason: expect.stringContaining('2026-12-29 12:30'),
      call: null,
    });
    expect(book).toHaveBeenCalledTimes(1);
  });

  it('is not announced by a second answer that still books it', async () => {
    answers(agreed, agreed);
    book.mockResolvedValue({ status: 'unconfirmed' });
    await expect(withCalendar()).resolves.toMatchObject({
      outcome: 'needs_human',
      messages: [],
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
      messages: [],
    });
    expect(book).not.toHaveBeenCalled();
  });

  it('may be refused, or offered, without booking anything', async () => {
    answers(
      { outcome: 'qualified', ...says('Ok, ti scrive un collega qui.') },
      says('Ti va domani alle 12:30, o alle 18:00?')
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
      messages: [],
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
      ...sends(...agreed.messages),
      outcome: 'qualified',
      call: '2026-12-29T11:30:00+00:00',
    });
    // Moving it is not for the agent.
    answers(
      { ...agreed, ...says('Spostata!'), call_start: '2026-12-29 18:00' },
      { outcome: 'needs_human', ...says('Se ne occupa un collega') }
    );
    await expect(withCalendar({ calendar: booked })).resolves.toMatchObject({
      ...sends('Se ne occupa un collega'),
      outcome: 'needs_human',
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
    const later = 'Un collega te la conferma a breve';
    const outcome = 'needs_human' as const;
    // Asking for it again, or only saying so.
    for (const call_start of [agreed.call_start, null]) {
      answers({ ...agreed, call_start }, { outcome, ...says(later) });
      await expect(
        withCalendar({ calendar: requested })
      ).resolves.toMatchObject({ outcome, ...sends(later), call: null });
      expect(correction()).toContain('non ha ancora confermato');
    }
    expect(book).not.toHaveBeenCalled();
  });

  it('is only offered again to who missed one, whatever the chat says', async () => {
    const again = says('Ti va domani alle 12:30?');
    const missed = {
      missedCall: 'lunedì 28 dicembre 2026 alle ore 12:30',
      initiative: { why: 'missed_call' as const, wroteSince: false },
    };
    // Asking for it, or only saying so.
    for (const call_start of [agreed.call_start, null]) {
      answers({ ...agreed, call_start }, again);
      await expect(withCalendar(missed)).resolves.toMatchObject({
        ...sends(...again.messages),
        outcome: 'continue',
        call: null,
      });
      expect(correction()).toContain('non si può ancora fissare niente');
    }
    expect(book).not.toHaveBeenCalled();
    const [{ systemPrompt, messages: chat }] =
      generateStructured.mock.lastCall!;
    expect(systemPrompt).toContain(`Chiamata saltata: ${missed.missedCall}`);
    expect(chat.at(-1).content).toContain('non si è presentata');
  });

  it('lets the agent share the booking page', async () => {
    answers(says('Scegli qui: https://cal.com/ada/intro'));
    await withCalendar();
    expect(generateStructured).toHaveBeenCalledTimes(1);
  });
});
