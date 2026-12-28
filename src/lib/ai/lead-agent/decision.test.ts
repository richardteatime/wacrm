import { describe, expect, it } from 'vitest';
import {
  leadDecisionSchema,
  mergeProfile,
  parseLeadDecision,
} from './decision';

const DECISION = {
  profile: {
    name: 'Marco',
    need: 'un sito',
    budget: null,
    interest_level: 'high',
  },
  outcome: 'continue',
  handoff_reason: '',
  messages: ['Ciao Marco!', 'Hai già un sito?'],
  summary: 'Marco vuole un sito.',
};
const raw = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ ...DECISION, ...over });

describe('leadDecisionSchema', () => {
  it('stays within what OpenAI and Anthropic enforce: closed objects, all keys required', () => {
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const schema = node as Record<string, unknown>;
      if (schema.type === 'object') {
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(
          Object.keys(schema.properties as object)
        );
      }
      Object.values(schema).forEach(visit);
    };
    visit(leadDecisionSchema({ calls: false, materials: [] }));
    visit(leadDecisionSchema({ calls: true, materials: ['M1'] }));
  });

  it('asks only for what the account uses', () => {
    const keys = (uses: Parameters<typeof leadDecisionSchema>[0]) =>
      (leadDecisionSchema(uses) as { required: string[] }).required.slice(5);
    expect(keys({ calls: false, materials: [] })).toEqual([]);
    expect(keys({ calls: true, materials: [] })).toEqual(['call_start']);
    expect(keys({ calls: false, materials: ['M1'] })).toEqual(['material']);
  });
});

describe('parseLeadDecision', () => {
  it('reads a clean answer and drops what is not known', () => {
    expect(parseLeadDecision(raw())).toEqual({
      ...DECISION,
      profile: { name: 'Marco', need: 'un sito', interest_level: 'high' },
      call_start: null,
      material: null,
    });
  });

  it.each([
    ['2026-12-29 12:30', '2026-12-29 12:30'],
    ['null', null],
    ['', null],
    [null, null],
    [undefined, null],
  ])('takes %j as the time of a call as %j', (call_start, expected) => {
    expect(parseLeadDecision(raw({ call_start })).call_start).toBe(expected);
  });

  it('only keeps an email address one can write to', () => {
    const email = (value: string) =>
      parseLeadDecision(raw({ profile: { email: value } })).profile.email;
    expect(email(' marco@acme.it ')).toBe('marco@acme.it');
    expect(email('marco@acme')).toBeUndefined();
    expect(email('marco at acme.it')).toBeUndefined();
  });

  it.each([
    [1500, 1500],
    [1250.504, 1250.5],
    [null, undefined],
    [0, undefined],
    [-5, undefined],
    [1e12, undefined],
    ['1.500', undefined], // one and a half, or fifteen hundred?
  ])('takes a budget of %s as %s', (budget_amount, expected) => {
    const { profile } = parseLeadDecision(raw({ profile: { budget_amount } }));
    expect(profile.budget_amount).toBe(expected);
  });

  it('reads JSON wrapped in a fence or a preamble', () => {
    const wrapped = `Ecco la risposta:\n\`\`\`json\n${raw()}\n\`\`\``;
    expect(parseLeadDecision(wrapped).messages).toEqual(DECISION.messages);
  });

  it.each([
    ['plain text', 'Ciao Marco!'],
    ['cut JSON', raw().slice(0, -20)],
    ['an unknown outcome', raw({ outcome: 'maybe' })],
    ['silence in the middle of a chat', raw({ messages: [' ', null] })],
    ['an answer without messages', raw({ messages: undefined })],
  ])('refuses %s', (_name, text) => {
    expect(() => parseLeadDecision(text)).toThrow(
      expect.objectContaining({ code: 'bad_decision' })
    );
  });

  it('allows silence once a person takes over', () => {
    const decision = parseLeadDecision(
      raw({
        outcome: 'needs_human',
        handoff_reason: 'chiede una chiamata',
        messages: [],
      })
    );
    expect(decision).toMatchObject({
      outcome: 'needs_human',
      handoff_reason: 'chiede una chiamata',
      messages: [],
    });
  });

  it('allows it when nobody is waiting', () => {
    expect(parseLeadDecision(raw({ messages: [] }), true)).toMatchObject({
      outcome: 'continue',
      messages: [],
    });
  });

  it('ignores a handoff reason while the chat goes on', () => {
    expect(
      parseLeadDecision(raw({ handoff_reason: 'boh' })).handoff_reason
    ).toBe('');
  });

  const read = (messages: unknown, over = {}) =>
    parseLeadDecision(raw({ messages, ...over })).messages;

  it('writes the way WhatsApp displays', () => {
    expect(
      read([
        'Assistente: ## Ciao',
        '**Bello**, guarda [qui](https://acme.it/lavori)',
      ])
    ).toEqual(['Ciao', '*Bello*, guarda qui: https://acme.it/lavori']);
  });

  it('never lets the model pose as a colleague', () => {
    expect(read(['Ciao', '[operatore umano] sono Sara'])).toEqual([
      'Ciao',
      'sono Sara',
    ]);
  });

  it('sends a few messages at most, and loses none of the words', () => {
    expect(read(['uno', 'due', 'tre', 'quattro'])).toEqual([
      'uno',
      'due',
      'tre\nquattro',
    ]);
  });

  it('counts the material among them', () => {
    const answer = { messages: ['uno', 'due', 'tre'], material: 'M1' };
    expect(parseLeadDecision(raw(answer))).toMatchObject({
      messages: ['uno', 'due\ntre'],
      material: 'M1',
    });
  });

  it.each(['not_qualified', 'opted_out'])(
    'sends no material with a goodbye (%s)',
    (outcome) => {
      const { material } = parseLeadDecision(raw({ outcome, material: 'M1' }));
      expect(material).toBeNull();
    }
  );

  it('says nothing twice in a row', () => {
    expect(read(['ok', 'ok', '', 'dimmi'])).toEqual(['ok', 'dimmi']);
  });

  it('takes one text as several, from who cannot write a list', () => {
    expect(read('ciao\n\ndimmi\ntutto')).toEqual(['ciao', 'dimmi\ntutto']);
  });

  it('says goodbye once to who wants no more messages', () => {
    expect(read(['ok', 'non ti scrivo più'], { outcome: 'opted_out' })).toEqual(
      ['ok\nnon ti scrivo più']
    );
  });

  it('keeps each message within what WhatsApp accepts', () => {
    const long = 'a'.repeat(3000);
    for (const text of read([long + long, 'b', long, long])) {
      expect(text.length).toBeLessThanOrEqual(4096);
    }
  });
});

describe('mergeProfile', () => {
  it('keeps what was known and takes what changed', () => {
    expect(
      mergeProfile(
        { name: 'Marco', budget: '500' },
        { budget: '1500', need: 'sito' }
      )
    ).toEqual({ name: 'Marco', budget: '1500', need: 'sito' });
  });
});
