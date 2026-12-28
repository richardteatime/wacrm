// Tokens like {{ contact.first_name }} in the text given for a template's
// variable. `fillTemplateVariables` replaces them; the editors offer them.

export const TEMPLATE_TOKENS = [
  'contact.first_name',
  'contact.name',
  'calendar.two_times',
] as const;
export type TemplateToken = (typeof TEMPLATE_TOKENS)[number];

export const TOKEN_RE = /\{\{\s*([\w.]+)\s*\}\}/g;

/** Every token in the text is one we can fill in without anybody there. */
export function hasOnlyKnownTokens(text: string): boolean {
  return Array.from(text.matchAll(TOKEN_RE)).every(([, token]) =>
    TEMPLATE_TOKENS.some((known) => known === token)
  );
}
