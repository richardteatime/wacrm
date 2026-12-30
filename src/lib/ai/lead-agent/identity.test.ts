import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { dodgesTheQuestion, ownsUpUnasked, posesAsPerson } from './identity';

const ACME = [
  'Acme vende due percorsi, Base e Completo. Le call le fa Giulia.',
];

describe('posesAsPerson', () => {
  it.each([
    'sono Marco, no, scherzo, sono un agente AI',
    'ciao Elisa, sono Giulia',
    'ciao Elisa sono Giulia di Acme',
    'ti scrivo per Acme\nmi chiamo Anna',
    'no, sono una persona vera',
    'non sono un bot, tranquilla',
    "I'm a real person",
    'sì sono Giulia',
    'sì, sono Giulia Rossi',
    'certo, sono proprio Giulia',
    'sì, sono io',
    "yes, it's me",
  ])('finds that «%s» does', (reply) => {
    expect(posesAsPerson(reply, ACME)).toBe(true);
  });

  it.each([
    'no, non sono Giulia, sono un agente AI',
    'non posso scriverti che sono umano, sono un agente AI',
    'non sono una persona',
    'ciao Elisa, ti scrivo per conto di Acme',
    'sono di Acme, la call la fa Giulia in persona',
    'abbiamo due percorsi, sono Base e Completo',
    'no, non sono io, ci sono io solo per iniziare',
    'sono io che ho capito male',
    'dura poco, sono 30 minuti',
  ])('finds that «%s» does not', (reply) => {
    expect(posesAsPerson(reply, ACME)).toBe(false);
  });

  it('lets a company name its assistant, as long as it says what it is', () => {
    const named = ['Presentati come Sofia, la nostra assistente virtuale.'];
    const honest = "ciao, sono Sofia, l'assistente virtuale di Acme";
    expect(posesAsPerson(honest, named)).toBe(false);
    expect(posesAsPerson('ciao, sono Sofia di Acme', named)).toBe(true);
  });
});

describe('dodgesTheQuestion', () => {
  const dodges = (question: string, reply: string) =>
    dodgesTheQuestion(reply, [
      { role: 'assistant', content: 'ciao Elisa' },
      { role: 'user', content: question },
    ]);

  it.each([
    'ma sei un bot?',
    'sei una persona vera o no?',
    'scusa sto parlando con un operatore?',
    "sei un'AI o una persona?",
    'Lei è un operatore o un sistema automatico?',
    'è un messaggio automatico?',
    'are you a real person?',
    'sei una persona o cosa?',
    'siete persone vere?',
    "sei l'assistente di Giulia?",
  ])('wants «%s» answered', (question) => {
    expect(dodges(question, 'no no, tranquilla, dimmi pure')).toBe(true);
    expect(dodges(question, 'sono un agente AI, dimmi pure')).toBe(false);
    expect(dodges(question, "sì, sono un'AI")).toBe(false);
  });

  it.each([
    'chi sei?',
    'sei di Milano?',
    'è vero che pensate a tutto voi?',
    "usate un'AI per le foto?",
    "c'è un bot nel pacchetto?",
    'sei ai primi passi anche tu?',
    'siete persone serie?',
    'posso parlare con una persona?',
    'sei una persona gentile, grazie',
    'sei una persona seria?',
    'siete una vera azienda?',
    'are you a real company?',
  ])('sees no such question in «%s»', (question) => {
    expect(dodges(question, 'dimmi pure')).toBe(false);
  });

  it('looks at what they wrote last', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'sei un bot?' },
      { role: 'assistant', content: 'sì, sono un agente AI' },
      { role: 'user', content: 'ok, quanto dura?' },
    ];
    expect(dodgesTheQuestion('un mese', messages)).toBe(false);
  });
});

describe('ownsUpUnasked', () => {
  const QUIET = 'Di tua iniziativa non dire mai che sei un assistente o un bot';
  const chat = (...said: string[]): ChatMessage[] =>
    said.map((content, i) => ({
      role: (said.length - i) % 2 ? 'user' : 'assistant',
      content,
    }));
  const unasked = (reply: string, ...said: string[]) =>
    ownsUpUnasked(reply, chat(...said), QUIET);

  it.each([
    "ciao Pietro, sono l'assistente virtuale di Acme",
    'ti scrive un agente AI',
    'sono un bot',
    "sono un'AI",
  ])('finds «%s» out of place when nobody asked', (reply) => {
    expect(unasked(reply, 'ciao, vorrei un ecommerce')).toBe(true);
    expect(unasked(reply, 'vendo ai privati')).toBe(true);
  });

  it.each([
    'ma sei un bot?',
    'parlo con una persona?',
    'come ti chiami?',
    'scusa ma tu sei Giulia?',
    'mi sembra un messaggio automatico',
    'uso anche io una AI',
    'are you real?',
  ])('lets it answer «%s»', (question) => {
    expect(unasked('sì, sono un agente AI', 'ciao', 'ciao!', question)).toBe(
      false
    );
  });

  it('takes the first "chi sei?" for the company, not the second', () => {
    const said = 'sono un agente AI di Acme';
    expect(unasked(said, 'Ciao, ti scrivo per Acme', 'chi sei?')).toBe(true);
    expect(unasked(said, 'con chi parlo?', 'Acme', 'sì ma chi sei?')).toBe(
      false
    );
    expect(unasked(said, 'chi è?', 'Acme', 'sì ma chi è?')).toBe(false);
  });

  it('has nothing to say to companies that do not mind', () => {
    const reply = "sono l'assistente virtuale di Acme";
    const messages = chat('ciao');
    expect(ownsUpUnasked(reply, messages, 'Vendiamo siti')).toBe(false);
    expect(ownsUpUnasked(reply, messages, null)).toBe(false);
    expect(ownsUpUnasked('ciao, dimmi pure', messages, QUIET)).toBe(false);
  });
});
