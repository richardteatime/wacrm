import type { ChatMessage } from '../types';

// What the lead agent says about itself. It never passes for a person, and
// whoever asks is told that it is an AI. Unasked, a company may rather not
// have it said: its instructions tell. Models know all this and still slip
// when they answer off the cuff, so each reply is checked.

const NAME = String.raw`\p{Lu}[\p{Ll}'’]+`;
const OPENING = String.raw`[Cc]iao|[Ss]alve|[Bb]uongiorno|[Bb]uonasera|[Hh]i|[Hh]ello|[Hh]ola|[Ss][iìí]|[Yy]es|[Cc]erto|[Ee]satto`;
/** "sono Marco", "ciao Elisa, sono Giulia"; and is it one of a list? */
const INTRODUCTION = new RegExp(
  String.raw`(?:^|[.,;:!?…]\s*|\b(?:${OPENING})\s+(?:${NAME}\s+)?)(?:[Ii]o\s+)?(?:[Ss]ono|[Mm]i chiamo|I['’]m|I am|[Mm]y name is|[Ss]oy|[Mm]e llamo)\s+(?:(?:proprio|davvero|sempre)\s+)?(${NAME})((?:\s+${NAME})*(?:,|\s+(?:[eoy]|and|or))\s+\p{Lu})?`,
  'gmu'
);

const OWNS_UP =
  /\b(?:agente|assistente|asistente)\s+(?:ai|ia|virtuale|virtual|digitale|automatic[oa])\b|\b(?:ai|virtual)\s+(?:agent|assistant)\b|(?<!\bnon? )\b(?:sono|soy|i['’]m|i am)\s+(?:una?\s+|un['’]\s?|l['’]|an?\s+|el\s+)?(?:(?:chat)?bot|robot|ai|ia|assistente|asistente|assistant|intelligenza artificiale)\b|\b(?:messaggio|risposta)\s+automatic[oa]\b/i;

const DENIES =
  /\b(?:non sono|no soy|i['’]m not|i am not)\s+(?:una?\s+|un['’]|an?\s+)?(?:(?:chat)?bot|robot|risponditore|macchina|machine|ai|ia|intelligenza artificiale|assistente virtuale)\b|(?<!\bnon? )\b(?:sono|soy)\s+(?:davvero\s+|proprio\s+)?(?:una persona|un['’]?\s?(?:umano|essere umano|operat\w+)|uman[oa]|human[oa])\b|\bi(?:['’]m| am)\s+(?:a\s+)?(?:real|human|person)\b|(?<!\b(?:non?|ci) )\b(?:sono (?:proprio )?io|it['’]s me|soy yo)\b(?!\s+(?:che|a|ad|who|que|quien)\b)/i;

/** Does it take a name, or say that it is not an AI? */
export function posesAsPerson(
  text: string,
  /** What the company wrote. */
  sources: string[]
): boolean {
  if (!OWNS_UP.test(text) && DENIES.test(text)) return true;
  return Array.from(text.matchAll(INTRODUCTION)).some(([, name, isListed]) => {
    const isTheirs = sources.some((source) => source.includes(name));
    // "sono Base e Completo", "sono Sofia, l'assistente virtuale di Acme".
    return !(isTheirs && (isListed || OWNS_UP.test(text)));
  });
}

/** What they wrote since our last answer, and what they had before. */
function theirWords(messages: ChatMessage[]) {
  const answered = messages.findLastIndex((m) => m.role === 'assistant');
  const theirs = (part: ChatMessage[]) =>
    part
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .join('\n');
  return {
    now: theirs(messages.slice(answered + 1)),
    before: theirs(messages.slice(0, answered + 1)),
  };
}

const ADDRESS = String.raw`(?<!\p{L})(?:sei|siete|lei [eè]['’]?|parlo con|parlando con|are you|(?:talking|speaking) (?:to|with)|eres|hablo con)\s+(?:(?:tu|davvero|proprio|forse|really)\s+)*(?:una?\s+|un['’]\s?|l['’]|an?\s+)?(?:(?:vera|real)\s+)?`;
const ASKS_PLAINLY = [
  // "sei un bot?", "sto parlando con un operatore?", "sei un'AI o una persona?"
  new RegExp(
    ADDRESS +
      String.raw`(?:(?:chat)?bot|robot|(?:ai|ia)(?=\s*\?|\s+o\s)|intelligenza artificiale|risponditore|macchina|machine|operat(?:ore|rice)|assistente|uman[oa]|human[oa]?|essere umano)(?!\p{L})[^?\n]*\?`,
    'iu'
  ),
  // "sei una persona vera?", not "sei una persona seria?" or "a real company?"
  new RegExp(
    ADDRESS +
      String.raw`(?:person[ae]?|ver[oa]|reale?)(?=\s*[?,]|\s+(?:o|or|ver[oaie]|real[ei]?|uman[oaie]|human|fisic[ah]e?|in carne|del|qui)(?!\p{L}))[^?\n]*\?`,
    'iu'
  ),
  // "è un messaggio automatico?"
  /(?<![\p{L}'’])(?:[eè]['’]?|is this|es)\s+(?:una?\s+|an?\s+)?(?:(?:chat)?bot|robot|risponditore|macchina|machine|(?:messaggio|risposta) automatic[oa])(?!\p{L})[^?\n]*\?/iu,
];

/** Do they ask it plainly, and get no answer? */
export function dodgesTheQuestion(
  reply: string,
  messages: ChatMessage[]
): boolean {
  const { now } = theirWords(messages);
  return ASKS_PLAINLY.some((asks) => asks.test(now)) && !OWNS_UP.test(reply);
}

const KEEPS_QUIET =
  /\bnon dire (?:mai )?che sei (?:una?\s+|un['’]|l['’])?(?:assistente|agente|bot|robot|ai|ia|intelligenza)\b/i;

const ASKS_WHO =
  /\b(?:chi (?:sei|[eè]['’]?|siete|parla|scrive)|con chi (?:sto parlando|parlo)|who (?:are you|is this)|qui[eé]n eres)(?!\p{L})/giu;
/** Loose on purpose: better one more honest answer than one less. */
const ASKS_WHAT =
  /\b(?:sei|siete|bot|chatbot|robot|chatgpt|gpt|uman\w+|human\w*|person[ae]?|real\w*|ver[oa]|finto|macchina|machine|automa\w+|risponditore|virtual\w*|artificial\w*|operat\w+|assistente|nome|name|chiami|chiama|llamas|are you|eres)\b/i;
const NAMES_AI = /\b(?:AI|IA)\b/;

/**
 * Does it say to be an assistant or an AI on its own, for a company that
 * wants it said only to those who ask? "Chi sei?" asks for the company,
 * unless they ask it again.
 */
export function ownsUpUnasked(
  reply: string,
  messages: ChatMessage[],
  instructions: string | null
): boolean {
  if (!KEEPS_QUIET.test(instructions ?? '') || !OWNS_UP.test(reply)) {
    return false;
  }
  const { now, before } = theirWords(messages);
  const isAsked =
    NAMES_AI.test(now) ||
    ASKS_WHAT.test(now.replace(ASKS_WHO, '')) ||
    (now.search(ASKS_WHO) >= 0 && before.search(ASKS_WHO) >= 0);
  return !isAsked;
}
