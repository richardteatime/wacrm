import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadCalendar,
  type AccountCalendar,
} from '@/lib/calendar/appointments';
import { fetchFreeTimes } from '@/lib/calendar/calcom';
import {
  missedCall,
  nextAppointment,
  type Appointment,
} from '@/lib/calendar/next-appointment';
import { localStamp, pickTwo, sayTwoTimes } from '@/lib/calendar/openings';
import { loadSendingRules } from '@/lib/whatsapp/sending-rules';

// The calendar as the lead agent sees it, only when the account has one.

export interface LeadCalendar extends AccountCalendar {
  /** Free times, earliest first. Also empty when Cal.com did not answer. */
  openings: string[];
  /** The call this lead already has. */
  appointment: Appointment | null;
}

export async function loadLeadCalendar(
  db: SupabaseClient,
  accountId: string,
  contactId: string | null,
  now: Date
): Promise<LeadCalendar | null> {
  const calendar = await loadCalendar(db, accountId);
  if (!calendar) return null;
  const appointment = contactId && (await nextAppointment(db, contactId, now));
  if (appointment) return { ...calendar, openings: [], appointment };
  const openings = await fetchFreeTimes(calendar.page, now).catch((err) => {
    // The lead still gets an answer, with the link to book by hand.
    console.warn('[lead agent] free times not available:', err);
    return [];
  });
  return { ...calendar, openings, appointment: null };
}

/**
 * The call this lead did not show up for, unless they have another one.
 * `when` is for the model.
 */
export async function loadMissedCall(
  db: SupabaseClient,
  accountId: string,
  contactId: string
): Promise<{ start: string; when: string } | null> {
  const start = await missedCall(db, contactId);
  if (!start) return null;
  const { timeZone } = await loadSendingRules(db, accountId);
  return { start, when: inFull(new Date(start), timeZone) };
}

/** Constant, like the rest of the instructions it follows. */
export const CALENDAR_INSTRUCTIONS = `APPUNTAMENTI
Puoi fissare una chiamata tra la persona e un collega. Gli orari liberi sono nella situazione attuale, in fondo. Dove queste regole dicono altro rispetto a quelle sopra, valgono queste.
- Quando la persona è in target, prima di passare la mano proponi la chiamata; se chiede di essere chiamata o di parlare con qualcuno, proponila subito. Scrivi in una frase i due orari "da proporre per primi" ("ti va una chiamata con un collega domani alle 12:30, o meglio alle 18:00?") e resta su "continue".
- Usa solo orari dell'elenco. Se nessuno dei due va bene, chiedi quando preferisce; se te l'ha già detto e a quell'ora non c'è niente, proponi tu il più vicino che c'è ("domenica no, ti va lunedì alle 09:00?"). Se lascia fare a te ("il primo che c'è", "quando volete"), è il primo dell'elenco: digli giorno e ora e vai avanti come se l'avesse scelto. Se però a quell'ora sai che lavora o ha un impegno, lui o chi deve esserci, prima chiedi se si libera.
- Il link per prenotare mandalo solo se l'elenco è vuoto o se vuole una data dopo l'ultima dell'elenco: lì ci sono le altre. Anche dopo averlo mandato, un orario dell'elenco che gli va bene lo fissi tu. Se non può in nessun modo, scegli "needs_human": si accorda con un collega in chat.
- Appena sceglie un orario, anche uno proposto da un messaggio automatico, fissalo: le domande rimaste le farà il collega. Per l'invito serve la sua email: se non la sai già, chiedila adesso (non prima) e lascia "call_start" null finché non te la dà. Intanto l'orario non è ancora suo: non dire che è segnato. Se l'email sembra incompleta, chiedi di riscriverla per intero. Se non ce l'ha o non vuole darla, non insistere: scegli "needs_human" e di' che l'orario lo conferma un collega.
- Per fissare scrivi l'orario in "call_start" e scegli "qualified": in "messages" conferma giorno e ora e di' che l'invito arriva via email. Senza "call_start" non è fissato niente: non dire il contrario.
- Con chi è in target, quindi, "qualified" non arriva appena hai capito abbastanza, ma quando l'orario è scelto, oppure quando la persona non vuole una chiamata: in quel caso non insistere e passa la mano in chat, con "qualified" se sai cosa le serve, altrimenti con "needs_human".
- Chi ha già una chiamata non ne fissa un'altra. Per spostarla o annullarla scegli "needs_human".
- Nel JSON aggiungi, accanto a "outcome", la chiave "call_start": l'orario scelto, copiato dall'elenco con la sua data ("2026-12-29 12:30"), oppure null.`;

const italian = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('it', options);

/** "lunedì 28 dicembre 2026 alle ore 12:30" */
const inFull = (at: Date, timeZone: string) =>
  italian({ dateStyle: 'full', timeStyle: 'short', timeZone }).format(at);

/** Free times by day: "martedì 29 dicembre, 2026-12-29: 09:00, 09:30". */
export function listOpenings(openings: string[], timeZone: string): string {
  const day = italian({
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone,
  });
  const days = new Map<string, string[]>();
  for (const start of openings) {
    const [date, time] = localStamp(start, timeZone).split(' ');
    const heading = `${day.format(new Date(start))}, ${date}`;
    days.set(heading, [...(days.get(heading) ?? []), time]);
  }
  return [...days]
    .map(([heading, times]) => `${heading}: ${times.join(', ')}`)
    .join('\n');
}

/** What the lead's state says about calls. */
export function calendarFacts(calendar: LeadCalendar, now: Date): string[] {
  const { appointment, openings, page, timeZone } = calendar;
  const facts = [
    `Adesso: ${inFull(now, timeZone)}`,
    `Link per prenotare: ${page.url}`,
  ];
  if (appointment) {
    const at = inFull(new Date(appointment.starts_at), timeZone);
    facts.push(
      appointment.status === 'booked'
        ? `Chiamata già fissata: ${at}. Se nella chat non risulta ancora confermata, confermala e scegli "qualified".`
        : `Chiamata chiesta per ${at}, ma il calendario non l'ha confermata: di' che un collega la conferma a breve e scegli "needs_human".`
    );
    return facts;
  }
  if (pickTwo(openings, now, timeZone).length > 0) {
    facts.push(
      `Da proporre per primi: ${sayTwoTimes(openings, now, timeZone, 'it')}`
    );
  }
  facts.push(
    openings.length > 0
      ? `Orari liberi:\n${listOpenings(openings, timeZone)}`
      : 'Orari liberi: nessuno'
  );
  return facts;
}
