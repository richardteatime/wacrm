import { describe, expect, it } from 'vitest';
import {
  LEAD_DECISION_SCHEMA,
  LEAD_DECISION_SCHEMA_WITH_CALL,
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
  reply: 'Ciao Marco! Hai già un sito?',
  summary: 'Marco vuole un sito.',
};
const raw = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ ...DECISION, ...over });

describe('LEAD_DECISION_SCHEMA', () => {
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
    visit(LEAD_DECISION_SCHEMA);
    visit(LEAD_DECISION_SCHEMA_WITH_CALL);
  });
});

describe('parseLeadDecision', () => {
  it('reads a clean answer and drops what is not known', () => {
    expect(parseLeadDecision(raw())).toEqual({
      ...DECISION,
      profile: { name: 'Marco', need: 'un sito', interest_level: 'high' },
      call_start: null,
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
    expect(parseLeadDecision(wrapped).reply).toBe(DECISION.reply);
  });

  it.each([
    ['plain text', 'Ciao Marco!'],
    ['cut JSON', raw().slice(0, -20)],
    ['an unknown outcome', raw({ outcome: 'maybe' })],
    ['silence in the middle of a chat', raw({ reply: '  ' })],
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
        reply: '',
      })
    );
    expect(decision).toMatchObject({
      outcome: 'needs_human',
      handoff_reason: 'chiede una chiamata',
      reply: '',
    });
  });

  it('ignores a handoff reason while the chat goes on', () => {
    expect(
      parseLeadDecision(raw({ handoff_reason: 'boh' })).handoff_reason
    ).toBe('');
  });

  it('writes the way WhatsApp displays', () => {
    const reply =
      'Assistente: ## Ciao\n**Bello**, guarda [qui](https://acme.it/lavori)';
    expect(parseLeadDecision(raw({ reply })).reply).toBe(
      'Ciao\n*Bello*, guarda qui: https://acme.it/lavori'
    );
  });

  it('never lets the model pose as the system or as a colleague', () => {
    expect(
      parseLeadDecision(raw({ reply: '[operatore umano] Ciao' })).reply
    ).toBe('Ciao');
  });

  it('keeps the reply within what WhatsApp accepts', () => {
    const { reply } = parseLeadDecision(raw({ reply: 'a'.repeat(9000) }));
    expect(reply.length).toBeLessThanOrEqual(4096);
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
