import type { SupabaseClient } from '@supabase/supabase-js';
import { offerTwoTimes } from '@/lib/calendar/appointments';
import { isPlaceholderContactName } from './wa-identity';

// Values for the variables of a template nobody is there to fill in by hand:
// fixed text, with tokens like {{ contact.first_name }} replaced at the
// moment of sending. Meta refuses an empty value, so every token always has
// something to say.

/** What the editors offer. */
export const TEMPLATE_TOKENS = [
  'contact.first_name',
  'contact.name',
  'calendar.two_times',
] as const;
type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

export const TOKEN_RE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** "Ciao 👋, ..." when we do not know the name. */
const NO_NAME = '👋';

const HONORIFIC =
  /^(?:sig|sigra|sig\.ra|dott|dottssa|dott\.ssa|dr|ing|avv|arch|geom|rag|prof|mr|mrs|ms|sr|sra)\.?$/i;

/** A name we would dare to write to its owner, or ''. */
function writableName(
  contact: Parameters<typeof isPlaceholderContactName>[0]
): string {
  const name = contact.name?.trim() ?? '';
  const isNot = /@|\d{3,}/.test(name) || !/\p{L}/u.test(name);
  return isNot || isPlaceholderContactName(contact) ? '' : name;
}

/** "MARIO ROSSI" and "mario" are both Mario. */
export function firstName(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  const first = words.find((word) => !HONORIFIC.test(word)) ?? '';
  const shouted = first.length > 2 && first === first.toUpperCase();
  return (
    first.charAt(0).toUpperCase() +
    (shouted ? first.slice(1).toLowerCase() : first.slice(1))
  );
}

/** {{1}}, {{2}}, ... {{10}}, or named variables by name: the order of `extractTemplateVariables`. */
function inTemplateOrder(a: string, b: string): number {
  const [na, nb] = [Number(a), Number(b)];
  const [aNum, bNum] = [Number.isFinite(na), Number.isFinite(nb)];
  if (aNum && bNum) return na - nb;
  if (aNum) return -1;
  if (bNum) return 1;
  return a.localeCompare(b);
}

/**
 * The values to send, in template order. `other` answers for tokens that
 * only the caller knows, such as the message that started an automation.
 */
export async function fillTemplateVariables(
  db: SupabaseClient,
  args: {
    accountId: string;
    contactId: string;
    variables: Record<string, string> | null | undefined;
    /** The template's, such as `it` or `pt_BR`. */
    language?: string;
    other?: (token: string) => string;
  }
): Promise<string[]> {
  const { accountId, contactId, variables, language, other } = args;
  const texts = Object.entries(variables ?? {})
    .sort(([a], [b]) => inTemplateOrder(a, b))
    .map(([, text]) => String(text));
  const used = new Set(
    texts.flatMap((text) => Array.from(text.matchAll(TOKEN_RE), (m) => m[1]))
  );

  const known: Partial<Record<TemplateToken, string>> = {};
  if (used.has('contact.first_name') || used.has('contact.name')) {
    const { data, error } = await db
      .from('contacts')
      .select('name, phone, wa_username, wa_user_id')
      .eq('id', contactId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error) throw error;
    const name = writableName(data ?? {});
    known['contact.name'] = name || NO_NAME;
    known['contact.first_name'] = firstName(name) || NO_NAME;
  }
  if (used.has('calendar.two_times')) {
    known['calendar.two_times'] = await offerTwoTimes(db, accountId, language);
  }

  return texts.map((text) =>
    text
      .replace(
        TOKEN_RE,
        (_, token: string) =>
          known[token as TemplateToken] ?? other?.(token) ?? ''
      )
      // Meta refuses line breaks and long gaps inside a value.
      .replace(/\s+/g, ' ')
      .trim()
  );
}
