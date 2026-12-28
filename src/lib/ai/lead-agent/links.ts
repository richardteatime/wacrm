// Links the lead agent may write. Models invent plausible URLs, and a
// customer cannot tell; so every link or email address in a reply must
// already exist in what the business (or the lead) wrote.

// Where a link ends. The brackets, bars and quotes are what people and
// Markdown put around one: "[acme.it/x](https://acme.it/x)" is two links.
const REST = String.raw`[^\s<>"'\`\]|“”‘’«»…]+`;
const HOST = String.raw`(?:[a-z0-9-]+\.)+`;
// Bare names count too: WhatsApp turns "sito.it" into a link. Endings that
// are also everyday words only count with a path, or "certo.io penso" would
// be read as a site. Others never do: "P.IVA/CF" and "Next.js/React".
const ENDINGS =
  'agency|app|biz|ch|cloud|com|dev|eu|fr|it|link|net|online|org|page|shop|site|store|uk|website';
const ENDINGS_WITH_PATH = `${ENDINGS}|ai|at|be|bio|cc|co|de|ee|es|fm|gg|gl|gle|in|info|io|ly|me|nl|so|to|tv|us|xyz`;
const LINK_RE = new RegExp(
  [
    String.raw`https?:\/\/${REST}`,
    String.raw`[\w.+-]+@${HOST}[a-z]{2,24}`,
    String.raw`www\.${REST}`,
    String.raw`${HOST}(?:${ENDINGS_WITH_PATH})\/${REST}`,
    String.raw`${HOST}(?:${ENDINGS})(?![\w-])`,
  ].join('|'),
  'gi'
);

interface Link {
  /** Comparable form: no scheme, no www., no trailing slash. */
  key: string;
  host: string;
}

function toLink(raw: string): Link | null {
  const clean = raw.replace(/[.,;:!?)\]}*_~]+$/g, '');
  if (!/^https?:/i.test(clean) && clean.includes('@')) {
    return { key: clean.toLowerCase(), host: '' };
  }
  try {
    const url = new URL(/^https?:/i.test(clean) ? clean : `https://${clean}`);
    const host = url.host.toLowerCase().replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    return { key: `${host}${path}${url.search}${url.hash}`, host };
  } catch {
    return null;
  }
}

export function extractLinks(content: string): Link[] {
  return Array.from(content.matchAll(LINK_RE), ([raw]) => toLink(raw)).filter(
    (link): link is Link => link !== null
  );
}

/**
 * Links in `reply` that appear nowhere in `sources`. Naming a known site
 * without a page is fine; a page we never saw on a known site is not.
 */
export function findUnknownLinks(reply: string, sources: string[]): string[] {
  const keys = new Set<string>();
  const hosts = new Set<string>();
  for (const link of sources.flatMap(extractLinks)) {
    keys.add(link.key);
    if (link.host) hosts.add(link.host);
  }
  return extractLinks(reply)
    .filter((link) => !keys.has(link.key) && !hosts.has(link.key))
    .map((link) => link.key);
}

/** `reply` without the sentences that carry an unknown link. */
export function withoutUnknownLinks(reply: string, sources: string[]): string {
  return reply
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => findUnknownLinks(sentence, sources).length === 0)
    .join(' ')
    .trim();
}
