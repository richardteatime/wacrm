import type { SupabaseClient } from '@supabase/supabase-js';
import { getT } from '@/lib/i18n/translate';

// A contact who asked not to be written to (migration 079). Every send path
// checks the mark here, so one STOP covers the bot, flows, automations,
// broadcasts, the inbox and the public API.

export type OptOutVia = 'message' | 'whatsapp' | 'ai' | 'team';

export interface OptOut {
  opted_out_at?: string | null;
  opted_out_via?: OptOutVia | null;
}

/** For the `contacts` part of a select. */
export const OPT_OUT_COLUMNS = 'opted_out_at, opted_out_via';

/** Nothing was sent, and trying again will not help. */
export class OptedOutError extends Error {
  constructor() {
    super(getT('LibErrors')('send.optedOut'));
    this.name = 'OptedOutError';
  }
}

/** They asked us to stop: not only WhatsApp to hide marketing. */
export function isSilenced(contact: OptOut | null | undefined): boolean {
  return (
    Boolean(contact?.opted_out_at) && contact?.opted_out_via !== 'whatsapp'
  );
}

/** `category` as in `message_templates`; unknown counts as marketing. */
export function isMarketing(category: string | null | undefined): boolean {
  return !/^(utility|authentication)$/i.test(category ?? '');
}

export function refusesTemplate(
  contact: OptOut | null | undefined,
  category: string | null | undefined
): boolean {
  if (!contact?.opted_out_at) return false;
  return isSilenced(contact) || isMarketing(category);
}

/**
 * Someone who writes again can be answered: by a person, not by a bot.
 * WhatsApp counts in whole seconds, and messages of the same one can reach
 * us in any order. There, the STOP is the last word.
 */
export function mayBeAnswered(
  contact: OptOut | null | undefined,
  lastInboundAt: string | null | undefined
): boolean {
  if (!isSilenced(contact)) return true;
  const second = (at: string) => Math.floor(Date.parse(at) / 1000);
  return (
    Boolean(lastInboundAt) &&
    second(lastInboundAt!) > second(contact!.opted_out_at!)
  );
}

// ------------------------------------------------------------
// Recognising the request
// ------------------------------------------------------------

/** Lower case, no accents, words separated by single spaces. */
function words(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const COURTESY =
  /\b(?:grazie(?: mille)?|per (?:favore|cortesia|piacere)|cortesemente|gentilmente|please|thanks|thank you|ok|okay|no|ciao|salve|buongiorno|buonasera|scus(?:a|ate|i)|hi|hello|sorry)\b/g;

const anyOf = (...parts: string[]) => `(?:${parts.join('|')})`;

const MESSAGES = anyOf(
  'messaggi\\w*',
  'comunicazioni',
  'pubblicita',
  'offerte',
  'promo',
  'promozioni',
  'notifiche',
  'spam'
);
const OUR_LIST = anyOf(
  'list\\w+',
  'rubrica',
  'elenco',
  'database',
  'archivi\\w*',
  'newsletter',
  'mailing',
  'contatti'
);
/** Orders, never "non mi scrivono" or "non mi disturbi affatto". */
const DO_NOT_WRITE = anyOf(
  'non mi (?:scriv(?:ere|ete|a)|contatt(?:are|ate|i)|disturbare)',
  'non ci (?:scriv(?:ere|ete|a)|contatt(?:are|ate|i)|disturbare)',
  'non (?:scriv|contatt|disturb)\\w*(?:mi|ci)'
);
const DO_NOT_SEND = `non ${anyOf(
  '(?:mi|ci) (?:mand|invi)(?:are|ate|i)',
  '(?:mand|invi)\\w*(?:mi|ci)'
)}`;
const NOTHING = anyOf(MESSAGES, 'niente', 'nulla');
const OTHER = '(?:i |le |la |altr\\w+ |vostr\\w+ |quest\\w+ |alcun\\w* )*';
/** The sentence ends here, or goes on to say it is about us. */
const FROM_US =
  '(?=$| (?:piu|da voi|da parte vostra|da nessuno|da questo numero|di questo (?:tipo|genere)|su (?:questo|whatsapp)|qui)\\b)';
const FROM_OUR_LIST = `da(?:i|gli|l|ll|lla|lle)? (?:vostr\\w+ )?${OUR_LIST}`;
const CAN_YOU =
  '(?:potete|puoi|puo|potreste|potresti|potrebbe|vorrei|voglio|desidero|come (?:posso|faccio a|si fa a))';
const NO_INTEREST =
  '(?:non (?:mi|ci) interessa|non (?:sono|siamo) (?:piu )?interessat[oaie])(?: piu)?';

/** The whole message, courtesies aside. */
const ASKS_TO_STOP = new RegExp(
  `^${anyOf(
    // STOP alone, or one that only says why or of what.
    `(?:${anyOf(NO_INTEREST, '(?:(?:vi|ti) )?ho (?:gia )?(?:detto|scritto)(?: di)?')} )?(?:stop+ ?)+(?:it|a tutto|tutto|all|basta|promotions?|marketing|(?:ai |i |con i |a |alle |le |con )?${MESSAGES}|${NO_INTEREST})?`,
    '(?:i want to )?unsubscribe(?: me)?(?: from (?:this|your|the) \\w+)?',
    'opt ?out',
    '(?:interromp|blocc)\\w+ (?:le )?(?:promozioni|promo)',
    '(?:detener|interromper|parar) (?:las |as )?promoc\\w+',
    '(?:disiscriv|cancell|rimuov|togli)\\w*mi',
    'mi (?:disiscriva|cancelli|rimuova|tolga)',
    'disiscrizione',
    `basta (?:con )?(?:quest\\w+ |i |le |la |tutt\\w+ )*${MESSAGES}`,
    'non voglio (?:piu )?(?:altri |i vostri |vostri )?messaggi\\w*(?: da voi)?',
    'non (?:scriv(?:ere|ete|a)|contatt(?:are|ate|i)|disturb(?:are|ate|i)) (?:mai )?piu',
    `non (?:mand|invi)(?:are|ate|i) (?:mai )?piu ${NOTHING}`,
    'no more messages',
    'leave me alone',
    'no me escrib\\w+ mas',
    'nao me escrev\\w+ mais',
    '(?:no quiero|nao quero) (?:mas |mais )?(?:recibir|receber) (?:mas |mais )?(?:mensajes|mensagens|promoc\\w+)',
    'lasci(?:ami|atemi|mi) (?:in pace|stare)'
  )}$`
);

/** The same, but often put as a question. */
const ASKS_TO_LEAVE = new RegExp(
  `^${anyOf(
    `(?:${CAN_YOU} )?(?:togli|cancell|elimin|rimuov|disiscriv)\\w*mi ${FROM_OUR_LIST}`,
    // Not "mi avete cancellato".
    `mi (?:${CAN_YOU} )?(?:togli|cancell|elimin|rimuov|disiscriv)(?:ere|ete|are|ate|e|i|a|o)? ${FROM_OUR_LIST}`,
    `(?:${CAN_YOU} )?disiscriv\\w*mi(?: da (?:voi|qui|tutto))?`,
    `mi (?:${CAN_YOU} )?disiscriv(?:ere|ete|i|a|o)(?: da (?:voi|qui|tutto))?`,
    `(?:voglio|vorrei|desidero|chiedo di) essere (?:tolt|cancellat|eliminat|rimoss|disiscritt)[oaie](?: ${FROM_OUR_LIST})?`,
    `${CAN_YOU} smetter(?:e|la) di (?:scriver|mandar|inviar|contattar|disturbar)(?:mi|ci)(?: ${MESSAGES})?`
  )}$`
);

/**
 * Anywhere in a short message. Only orders given to us: leads also tell us
 * about their own customers ("non smettono di scrivermi", "non invio più
 * preventivi a mano"), and one of those taken for a STOP is a lead lost.
 */
const ASKS_TO_STOP_WITHIN = new RegExp(
  anyOf(
    `(?<!\\b(?:perche|come mai|xche|xke|se|quando) (?:\\w+ )?)\\b${anyOf(
      `${DO_NOT_WRITE}(?: (?:mai )?piu\\b|$)`,
      'non (?:mi|ci) disturb(?:ate|i) (?:mai )?piu\\b',
      `${DO_NOT_SEND} (?:mai )?${anyOf('piu$', `piu ${OTHER}${NOTHING}\\b`, `${OTHER}${NOTHING}${FROM_US}`)}`
    )}`,
    `\\bnon (?:voglio|desidero|vorrei) (?:piu )?ricevere (?:piu )?${OTHER}${NOTHING}${FROM_US}`,
    `\\bnon (?:voglio|desidero|vorrei) (?:piu )?essere (?:piu )?(?:contattat|disturbat)[oaie]${FROM_US}`,
    `(?<!\\bnon )\\b(?:smettila|smettetela|smettete|smetti|smetta|finitela|finiscila|piantatela|piantala) ${anyOf('di (?:scriver|mandar|inviar|contattar|disturbar)(?:mi|ci)\\b', `con (?:quest\\w+ |i )?${MESSAGES}`)}`,
    `\\b(?:togli|cancell|elimin|rimuov)\\w* (?:subito )?(?:il mio|questo) (?:numero|contatto|nominativo)(?=$| ${FROM_OUR_LIST})`,
    `\\b(?:togli|cancell|elimin|rimuov|disiscriv)\\w*mi ${FROM_OUR_LIST}`,
    '(?<!\\b(?:not|don t|dont|never|to) )\\bstop (?:messaging|texting|contacting|writing(?: to)?|sending|spamming) (?:me|us)\\b',
    '^(?:do not|don t|dont) (?:contact|message|text|write)(?: to)? (?:me|us)(?=$| (?:again|any ?more|ever)\\b)',
    `\\b(?:remove|delete|take) (?:me|my (?:number|contact))(?=$| (?:off|from) (?:your |the )?${anyOf('list\\w*', 'database', 'contacts')})`
  )
);

/** Another way to reach them, or another moment: they still want to talk. */
const ONLY_NOT_LIKE_THIS =
  /\b(?:telefon\w*|phone|chiam\w+|call\w*|voce|vocal\w+|audio|e?mail|posta|sms|instagram|facebook|messenger|telegram|adesso|per (?:ora|oggi|il momento)|in questo momento|oggi|stasera|stanotte|a quest ora|di (?:notte|sera)|fino a|finche|(?:prima|dopo) (?:d\w*|l\w|il)|right now|tonight|today)\b/;

/** They end a mailing, but an ordinary conversation too. */
const MAY_ASK_TO_STOP = new RegExp(
  `^${anyOf(
    '(?:ho detto )?basta(?: cosi| scrivermi)?',
    '(?:annulla|cancella)(?:re|te)?(?: (?:l )?iscrizione)?',
    'cancellazione',
    'smett(?:ila|etela|ete)',
    '(?:fini|pianta)(?:scila|tela|la)',
    'fermatevi',
    'stoppa(?:te)?',
    'cancel|end|quit',
    // The words mailings teach in Spanish and Portuguese.
    '(?:darme de )?baja',
    'cancelar(?: suscripcion)?',
    'parar|salir|sair'
  )}$`
);

const SHORT_MESSAGE_WORDS = 14;

/**
 * Does this message ask us to stop writing? `unsure` means only if it
 * answers an automatic message. Everything subtler is left to whoever
 * reads the chat, the lead agent included.
 */
export function optOutRequest(
  text: string | null | undefined
): 'yes' | 'unsure' | null {
  const raw = text?.trim() ?? '';
  const all = words(raw);
  if (!all) return null;
  // In capitals it is the word they were told to write, whatever else is
  // there. Unless they always write in capitals, are open NON STOP, tell us
  // a name or ask about one ("STOP MOTION, quanto costa?").
  const asksAboutName =
    raw.includes('?') &&
    raw !== raw.toUpperCase() &&
    /^\W*STOP\s+\p{Lu}{2}/u.test(raw);
  if (/^\W*STOP\b(?![&-]\w)/.test(raw) && !asksAboutName) return 'yes';
  if (
    /(?<!\b[Nn][Oo][Nn][\s-]*)\bSTOP\W*$/.test(raw) &&
    raw !== raw.toUpperCase() &&
    !/\bsi chiama\b/i.test(raw)
  ) {
    return 'yes';
  }

  const core = all.replace(COURTESY, ' ').replace(/ +/g, ' ').trim();
  if (ASKS_TO_LEAVE.test(core)) return 'yes';
  // "Non mi scrivete più?" complains about silence.
  if (raw.endsWith('?')) return /^(?:stop+ ?)+$/.test(core) ? 'yes' : null;
  if (ASKS_TO_STOP.test(core) || ASKS_TO_STOP.test(all)) return 'yes';
  if (ASKS_TO_STOP.test(core.replace(/^(?:stop+ )+/, ''))) return 'yes';
  if (MAY_ASK_TO_STOP.test(core)) return 'unsure';
  if (all.split(' ').length > SHORT_MESSAGE_WORDS) return null;
  return ASKS_TO_STOP_WITHIN.test(core) && !ONLY_NOT_LIKE_THIS.test(core)
    ? 'yes'
    : null;
}

// ------------------------------------------------------------
// The mark
// ------------------------------------------------------------

/**
 * Mark a contact as opted out. Returns whether it is news: false when they
 * had already asked, so the caller does not say goodbye twice. Asking again
 * moves the time forward, as what they wrote in between is no longer waiting
 * for an answer. WhatsApp's own refusal is narrower and never replaces a STOP.
 */
export async function recordOptOut(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; via: OptOutVia; at?: string }
): Promise<boolean> {
  const { accountId, contactId, via, at = new Date().toISOString() } = args;
  const update = db
    .from('contacts')
    .update({ opted_out_at: at, opted_out_via: via })
    .eq('id', contactId)
    .eq('account_id', accountId);
  const { data, error } = await (
    via === 'whatsapp'
      ? update.is('opted_out_at', null)
      : update.or('opted_out_at.is.null,opted_out_via.eq.whatsapp')
  ).select('id');
  if (error) throw error;
  if ((data ?? []).length > 0) return true;
  if (via !== 'whatsapp') {
    const again = await db
      .from('contacts')
      .update({ opted_out_at: at })
      .eq('id', contactId)
      .eq('account_id', accountId)
      .lt('opted_out_at', at);
    if (again.error) throw again.error;
  }
  return false;
}

/** With `via`, only a mark that came from there is lifted. */
export async function liftOptOut(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; via?: OptOutVia }
): Promise<boolean> {
  let update = db
    .from('contacts')
    .update({ opted_out_at: null, opted_out_via: null })
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
    .not('opted_out_at', 'is', null);
  if (args.via) update = update.eq('opted_out_via', args.via);
  const { data, error } = await update.select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}
