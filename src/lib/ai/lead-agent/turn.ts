import type { CallResult } from '@/lib/calendar/appointments';
import { localStamp, namesTime } from '@/lib/calendar/openings';
import { getT } from '@/lib/i18n/translate';
import { generateStructured } from '../generate';
import {
  AiError,
  type AiConfig,
  type AiUsage,
  type ChatMessage,
} from '../types';
import { listOpenings, type LeadCalendar } from './calendar';
import type { LeadKnowledge } from './context';
import {
  leadDecisionSchema,
  mergeProfile,
  parseLeadDecision,
  type LeadDecision,
  type LeadProfile,
} from './decision';
import { findUnknownFigures } from './amounts';
import { dodgesTheQuestion, ownsUpUnasked, posesAsPerson } from './identity';
import { extractLinks, findUnknownLinks } from './links';
import { findMaterial, isAmong, materialCodes, toMessage } from './materials';
import {
  asTyped,
  fullText,
  withoutSentences,
  type LeadMessage,
} from './messages';
import {
  buildLeadSystemPrompt,
  type Initiative,
  type LeadFacts,
  type LeadPromptInput,
  type Silence,
} from './prompt';
import { framed, VOICE_NOTE } from './transcript';

/** A decision takes a few hundred tokens; the rest is room to think. */
const MAX_DECISION_TOKENS = 16_384;
/** The first answer, plus one chance to correct it. */
const MAX_MODEL_CALLS = 2;
/** Times it may answer again because the call it wanted was not to be had. */
const MAX_CALL_CORRECTIONS = 2;

export interface LeadTurnInput {
  config: AiConfig;
  /** From `loadTranscript`, oldest first. */
  messages: ChatMessage[];
  lead: LeadFacts;
  knowledge: LeadKnowledge;
  /** What earlier turns learned. */
  profile: LeadProfile;
  repliesSent: number;
  /** Null when the account takes no bookings. */
  calendar: LeadCalendar | null;
  /** See `LeadPromptInput`. */
  missedCall?: string | null;
  initiative?: Initiative;
  /** Books a call for this lead. */
  book: (
    calendar: LeadCalendar,
    call: { start: string; name: string | null; email: string }
  ) => Promise<CallResult>;
  /** Called once per model call, including the ones thrown away. */
  onUsage?: (usage: AiUsage | null) => void;
}

export interface LeadTurn extends Omit<
  LeadDecision,
  'messages' | 'call_start' | 'material'
> {
  messages: LeadMessage[];
  /** When the call with this lead is, if one is booked. */
  call: string | null;
}

/** An answer that can be acted on: whatever it says about a call is true. */
type SettledDecision = Omit<LeadDecision, 'call_start'> &
  Pick<LeadTurn, 'call'>;

/**
 * One turn of the lead agent: what to answer and what to make of the lead.
 * Apart from `book` it reads and writes nothing, so the queue and the
 * playground share it. Throws `AiError` when the provider fails or never
 * gives a usable answer.
 */
export async function decideLeadTurn(input: LeadTurnInput): Promise<LeadTurn> {
  const { config, profile, repliesSent } = input;
  const { material, ...decision } = await settleCall(modelFor(input), input);
  const outOfReplies =
    decision.outcome === 'continue' &&
    repliesSent + 1 >= config.autoReplyMaxPerConversation;
  return {
    ...decision,
    ...(outOfReplies && {
      outcome: 'needs_human' as const,
      handoff_reason: getT('Handoff')('reasonLimit'),
    }),
    messages: toMessages(config, decision.messages, material),
    profile: mergeProfile(profile, decision.profile),
  };
}

/**
 * What to write to a lead who stopped answering, or nothing when the agent
 * finds it better so. Like `decideLeadTurn`, but it only ever writes.
 */
export async function decideNudge(
  input: Omit<LeadTurnInput, 'book'>,
  silence: Silence
): Promise<LeadMessage[]> {
  const ask = modelFor({
    ...input,
    initiative: { why: 'silence', ...silence },
  });
  const { outcome, messages, material } = await ask();
  // Something to close or to pass on is not something to write first about.
  if (outcome !== 'continue' || messages.length === 0) return [];
  return toMessages(input.config, messages, material);
}

/** The messages as they go out, the material last. */
function toMessages(
  { leadAgent }: AiConfig,
  messages: string[],
  code: string | null
): LeadMessage[] {
  const material = findMaterial(leadAgent?.materials ?? [], code);
  // Some write the link as well: once is enough.
  const isMissing = material && !isAmong(material, messages);
  return [
    ...messages.map((text) => ({ text: asTyped(text) })),
    ...(isMissing ? [toMessage(material)] : []),
  ];
}

/** Answers with something we can act on. `note`: what was wrong before. */
type Ask = (note?: string) => Promise<LeadDecision>;

/** The model, told everything about this lead. */
function modelFor(input: Omit<LeadTurnInput, 'book'>): Ask {
  const { config, messages, lead, knowledge, profile, calendar } = input;
  const { missedCall, initiative } = input;
  const isNudge = initiative?.why === 'silence';
  const { criteria = null, materials = [] } = config.leadAgent ?? {};
  const sentByUs = messages
    .filter((m) => m.role === 'assistant')
    .map((m) => m.content);
  const codes = materialCodes(materials);
  const materialsSent = codes.filter((_, i) => isAmong(materials[i], sentByUs));
  const instructions: LeadPromptInput = {
    businessContext: config.systemPrompt,
    criteria,
    knowledge: knowledge.excerpts,
    lead,
    profile,
    repliesSent: input.repliesSent,
    maxReplies: config.autoReplyMaxPerConversation,
    linksSent: [
      ...new Set(sentByUs.flatMap(extractLinks).map((link) => link.key)),
    ],
    materials,
    materialsSent,
    calendar,
    missedCall,
    now: new Date(),
    initiative,
  };
  const ours = [
    config.systemPrompt ?? '',
    criteria ?? '',
    ...knowledge.documents,
  ];
  /** Links and figures come from here, or they are made up. */
  const sources = [
    ...ours,
    ...materials.map(({ url }) => url),
    calendar?.page.url ?? '',
    JSON.stringify(lead),
    ...messages.map((m) => m.content),
  ];
  // An address said aloud is easily misheard: it counts once it is written.
  const written = messages.filter(
    (m) => m.role === 'user' && !m.content.startsWith(VOICE_NOTE)
  );
  const given = [JSON.stringify(lead), ...written.map((m) => m.content)]
    .join('\n')
    .replace(/[^\S\n]/g, '')
    .toLowerCase();

  return async (note) => {
    let correction: string | undefined;
    for (let call = 1; ; call++) {
      const corrections = [note, correction].filter((n) => n !== undefined);
      const { text, usage } = await generateStructured({
        config,
        systemPrompt: buildLeadSystemPrompt({ ...instructions, corrections }),
        messages: framed(messages, initiative),
        schema: leadDecisionSchema({
          calls: calendar !== null,
          materials: codes,
        }),
        maxOutputTokens: MAX_DECISION_TOKENS,
        // The instructions are long, and with less they are not all followed.
        effort: 'high',
      });
      input.onUsage?.(usage);

      let decision: LeadDecision;
      try {
        decision = parseLeadDecision(text, isNudge);
      } catch (err) {
        const fixable = err instanceof AiError && err.code === 'bad_decision';
        if (!fixable || call === MAX_MODEL_CALLS) throw err;
        correction =
          "Non era utilizzabile: scrivi solo l'oggetto JSON richiesto.";
        continue;
      }

      // An invitation must not go to an address the model made up.
      const { email } = decision.profile;
      if (email && !given.includes(email.toLowerCase())) {
        delete decision.profile.email;
      }

      const { material } = decision;
      const reply = fullText(decision.messages);
      const unknown = [
        ...findUnknownLinks(reply, sources),
        ...(material && !codes.includes(material) ? [material] : []),
      ];
      const figures = findUnknownFigures(reply, sources);
      const problems = [
        ...(unknown.length > 0
          ? [
              `C'erano link, indirizzi o materiali che l'azienda non ha: ${unknown.join(', ')}. Scrivila senza. Se la persona ha chiesto proprio quello, di' che glielo manda un collega e scegli "needs_human".`,
            ]
          : []),
        ...(figures.length > 0
          ? [
              `C'erano cifre o numeri che non ti ha dato nessuno: ${figures.join(', ')}. Scrivila senza, nemmeno come esempio.`,
            ]
          : []),
        // Whoever is waiting may well ask for it again.
        ...(isNudge && material && materialsSent.includes(material)
          ? [
              `Il materiale ${material} l'ha già ricevuto: scegline un altro, oppure nessuno.`,
            ]
          : []),
        ...(posesAsPerson(reply, ours)
          ? [
              'Ti sei presentato come una persona. Sei un agente AI e non hai un nome: scrivila senza, nemmeno per scherzo.',
            ]
          : []),
        ...(dodgesTheQuestion(reply, messages)
          ? [
              "Ti ha chiesto se sei una persona o un bot e non gliel'hai detto: rispondi subito, nel primo messaggio, che sei un agente AI.",
            ]
          : []),
        // Asked once to think twice: if it says so again, they had asked.
        ...(call < MAX_MODEL_CALLS &&
        ownsUpUnasked(reply, messages, config.systemPrompt)
          ? [
              "Hai detto di essere un assistente o un'AI, ma la persona non te l'ha chiesto e l'azienda non vuole che tu lo dica di tua iniziativa. Scrivila senza, e se ti presenti usa le parole dell'azienda. Lascialo solo se ti ha chiesto proprio se sei una persona o un bot.",
            ]
          : []),
      ];
      if (problems.length === 0) return decision;
      if (call < MAX_MODEL_CALLS) {
        correction = problems.join('\n- ');
        continue;
      }
      // Nobody is waiting: better nothing than half of it.
      if (isNudge) return { ...decision, messages: [] };
      // Still inventing: send the rest, and let a person give the real link,
      // or say what there is to say when nothing is left.
      const kept = decision.messages
        .map((message) =>
          withoutSentences(
            message,
            (sentence) =>
              findUnknownLinks(sentence, sources).length > 0 ||
              figures.some((figure) => sentence.includes(figure)) ||
              posesAsPerson(sentence, ours)
          )
        )
        .filter(Boolean);
      const isLacking = unknown.length > 0 || kept.length === 0;
      return {
        ...decision,
        messages: kept,
        ...(isLacking &&
          decision.outcome === 'continue' && {
            outcome: 'needs_human' as const,
            handoff_reason: getT('Handoff')('reasonLink'),
          }),
      };
    }
  };
}

/**
 * An answer that fixes a call is sent only once the call is booked, because
 * it says so. When it cannot be, the lead gets another answer.
 */
async function settleCall(
  ask: Ask,
  { calendar, book, lead, profile, initiative }: LeadTurnInput
): Promise<SettledDecision> {
  const stamp = (start: string) =>
    calendar ? localStamp(start, calendar.timeZone) : '';
  const existing = calendar?.appointment;
  const booked = existing?.status === 'booked' ? existing.starts_at : null;
  let openings = calendar?.openings ?? [];
  let answer = await ask();
  for (let corrections = 0; ; corrections++) {
    const { call_start, ...decision } = answer;
    // Some say goodbye until a time that they forget to ask for.
    const named =
      decision.outcome === 'qualified' && !booked
        ? [...openings, ...(existing ? [existing.starts_at] : [])]
            .map(stamp)
            .find((time) => namesTime(fullText(decision.messages), time))
        : undefined;
    const wanted = call_start ?? named;
    if (
      !calendar ||
      !wanted ||
      decision.outcome === 'not_qualified' ||
      decision.outcome === 'opted_out' ||
      (booked && wanted === stamp(booked))
    ) {
      return { ...decision, call: booked };
    }

    const notBooked = {
      outcome: 'needs_human' as const,
      handoff_reason: getT('Handoff')('reasonCall', { time: wanted }),
      call: null,
      material: null,
    };
    // Still sure that it is booked: better silence, and a person.
    if (corrections === MAX_CALL_CORRECTIONS) {
      return { ...decision, ...notBooked, messages: [] };
    }

    const known = mergeProfile(profile, decision.profile);
    const email = known.email ?? lead.email;
    const start = openings.find((opening) => stamp(opening) === wanted);
    let problem: string;
    if (initiative) {
      // The times in the chat may be days old, and it cannot tell.
      problem = `Adesso non si può ancora fissare niente: proponi l'orario e aspetta che la persona lo confermi, con "call_start" null e "outcome" "continue".`;
    } else if (booked) {
      problem = `Questa persona ha già una chiamata e tu non puoi spostarla: di' che se ne occupa un collega, con "call_start" null e "outcome" "needs_human".`;
    } else if (existing) {
      problem = `Il calendario non ha ancora confermato la chiamata che ha chiesto. Non dire che è fissata: di' che un collega la conferma a breve, con "call_start" null e "outcome" "needs_human".`;
    } else if (!call_start) {
      problem = `La risposta dice un orario ma "call_start" è null, quindi non è fissato niente. Se la persona ha scelto quell'orario, scrivilo in "call_start"; altrimenti toglilo dalla risposta.`;
    } else if (!start) {
      problem = `L'orario ${JSON.stringify(wanted)} non è tra quelli liberi, quindi la chiamata non è fissata: proponi un orario dell'elenco, o il link per prenotare se è vuoto, con "call_start" null e "outcome" "continue".`;
    } else if (!email) {
      problem = `Per fissare la chiamata manca l'email scritta, quindi non è fissata: chiedi di scriverla qui, dicendo che serve per l'invito, con "call_start" null e "outcome" "continue".`;
    } else {
      const name = known.name ?? lead.name;
      const result = await book(calendar, { start, name, email });
      if (result.status === 'booked') {
        const outcome =
          decision.outcome === 'needs_human' ? 'needs_human' : 'qualified';
        return { ...decision, outcome, call: start };
      }
      if (result.status === 'unconfirmed') {
        const { call_start, messages, summary } = await ask(
          `Il calendario non ha confermato l'orario ${wanted}. Non dire che la chiamata è fissata: di' che un collega conferma l'orario a breve, con "call_start" null e "outcome" "needs_human".`
        );
        return {
          ...decision,
          ...notBooked,
          messages: call_start ? [] : messages,
          summary,
        };
      }
      openings = result.openings;
      problem = `L'orario ${wanted} è appena stato preso, quindi la chiamata non è fissata. Orari liberi adesso:\n${listOpenings(openings, calendar.timeZone) || 'nessuno'}\nScusati e proponi due di questi, con "call_start" null e "outcome" "continue".`;
    }
    answer = await ask(problem);
  }
}
