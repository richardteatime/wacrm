import { getT } from '@/lib/i18n/translate';
import { parseMediaUrl } from '@/lib/storage/media-ref';
import {
  isMediaHeaderKind,
  type MediaHeaderKind,
} from '@/lib/whatsapp/media-header-types';
import { extractLinks } from './links';
import { asRead, type LeadMessage } from './messages';
import { LeadSettingsError } from './settings-error';

// Links and files the agent sends by itself. The owner says when, in words;
// the model picks one by its code and never sees, or writes, where it is.

/** One of `ai_configs.materials` (migration 085). */
export interface Material {
  kind: 'link' | MediaHeaderKind;
  /** Of a file, the lead reads it too: see `LeadMessage.text`. */
  title: string;
  when: string;
  /** Where the link goes, or where we keep the file. */
  url: string;
}

export const MATERIAL_LIMITS = { max: 15, title: 60, when: 300 } as const;

const KIND_NAME: Record<Material['kind'], string> = {
  link: 'link',
  image: 'immagine',
  video: 'video',
  document: 'documento',
};

const codeOf = (index: number) => `M${index + 1}`;

export function materialCodes(materials: Material[]): string[] {
  return materials.map((_, i) => codeOf(i));
}

export function findMaterial(
  materials: Material[],
  code: string | null
): Material | null {
  return materials.find((_, i) => codeOf(i) === code) ?? null;
}

export function toMessage({ kind, title, url }: Material): LeadMessage {
  return kind === 'link'
    ? { text: url }
    : { text: title, media: { kind, url } };
}

/** Is it in one of these messages, as `asRead` shows them? */
export function isAmong(material: Material, messages: string[]): boolean {
  const { kind, url } = material;
  if (kind !== 'link') {
    const file = asRead(toMessage(material));
    return messages.some((message) => message.includes(file));
  }
  const [link] = extractLinks(url);
  return messages
    .flatMap(extractLinks)
    .some((other) => other.key === link?.key);
}

/** The same at every turn, like the rest of the instructions around it. */
export function materialInstructions(materials: Material[]): string {
  const list = materials.map(
    ({ kind, title, when }, i) =>
      `${codeOf(i)} (${KIND_NAME[kind]}) "${title}"\n   Quando: ${when}`
  );
  return `MATERIALI DA MANDARE
Link e file che l'azienda vuole far vedere. Mandarli tocca a te: chi vede qualcosa di concreto risponde più volentieri di chi riceve solo domande. Dove queste regole dicono altro rispetto a quelle sui link, valgono queste.
- Appena ciò che sai della persona corrisponde a un "quando", manda quel materiale, anche se non l'ha chiesto. Uno per risposta, non di più: se ne valgono due, quello più vicino a ciò che ha appena scritto. A chi si lamenta, nessuno.
- Per mandarlo scrivi il suo codice in "material": parte da solo, subito dopo i tuoi messaggi. In quel caso scrivine al massimo due: l'ultimo dice in poche parole cosa sta per vedere e, se ci sta, porta la domanda ("guarda questi due, quale si avvicina di più a quello che hai in mente?"). Il link e il codice non li scrivi mai tu.
- Se il "quando" vuole prima qualcosa (per esempio l'email), chiedilo e manda il materiale solo dopo che l'ha dato.
- Quelli già inviati non si rimandano, a meno che la persona li chieda di nuovo.
- Se scrivi che mandi qualcosa, il codice deve esserci in questa stessa risposta. Ciò che non è in elenco, né tra le informazioni dell'azienda, non prometterlo tu: lo manderà un collega.
- Nel JSON aggiungi la chiave "material": il codice ("M1"), oppure null.

${list.join('\n')}`;
}

// ------------------------------------------------------------
// Saving them
// ------------------------------------------------------------

/** The materials somebody wants to save. Throws `LeadSettingsError`. */
export function parseMaterials(raw: unknown, accountId: string): Material[] {
  const t = getT('Api');
  const { max, title: maxTitle, when: maxWhen } = MATERIAL_LIMITS;
  if (!Array.isArray(raw) || raw.length > max) {
    throw new LeadSettingsError(t('ai.materialsTooMany', { max }));
  }
  const materials: Material[] = [];
  for (const [i, item] of raw.entries()) {
    const n = i + 1;
    const title = oneLine(item?.title);
    if (!title || title.length > maxTitle) {
      throw new LeadSettingsError(t('ai.materialTitle', { n, max: maxTitle }));
    }
    // By its title we know which file was sent already.
    const same = title.toLowerCase();
    if (materials.some((other) => other.title.toLowerCase() === same)) {
      throw new LeadSettingsError(t('ai.materialRepeated', { n }));
    }
    const when = oneLine(item.when);
    if (!when || when.length > maxWhen) {
      throw new LeadSettingsError(t('ai.materialWhen', { n, max: maxWhen }));
    }
    const { kind } = item;
    if (kind === 'link') {
      const url = toWebAddress(oneLine(item.url));
      if (!url) throw new LeadSettingsError(t('ai.materialLink', { n }));
      materials.push({ kind, title, when, url });
      continue;
    }
    const url = oneLine(item.url);
    const owner = parseMediaUrl(url)?.owner;
    const isOurs = owner?.kind === 'account' && owner.id === accountId;
    if (!isMediaHeaderKind(kind) || !isOurs) {
      throw new LeadSettingsError(t('ai.materialFile', { n }));
    }
    materials.push({ kind, title, when, url });
  }
  return materials;
}

function oneLine(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/** "acme.it/lavori" will do, but it leaves with the scheme: see `previewUrl`. */
function toWebAddress(typed: string): string | null {
  const url = /^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  try {
    const { protocol, hostname } = new URL(url);
    const isWeb = protocol === 'https:' || protocol === 'http:';
    return isWeb && hostname.includes('.') && !url.includes(' ') ? url : null;
  } catch {
    return null;
  }
}
