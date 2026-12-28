/** As in the database (migration 079). */
export const MAX_DAILY_CAP = 100_000;

/** Null for no limit, undefined when it is not one we can keep. */
export function parseDailyCap(raw: string): number | null | undefined {
  const text = raw.trim();
  if (!text) return null;
  const cap = Number(text);
  return Number.isInteger(cap) && cap >= 1 && cap <= MAX_DAILY_CAP
    ? cap
    : undefined;
}
