import { getT } from '@/lib/i18n/translate';
import { LeadSettingsError } from './settings-error';

// After how many hours of silence the agent writes first, in its own words
// (`ai_configs.nudge_hours`, migration 086).

export const NUDGE_LIMITS = {
  max: 2,
  /** Between one and the next, and before the first. */
  gapHours: 2,
  /** WhatsApp takes free text for 24: the rest is room for delays. */
  maxHours: 22,
} as const;

/** The hours somebody wants to save. Throws `LeadSettingsError`. */
export function parseNudgeHours(raw: unknown): number[] {
  const t = getT('Api');
  const { max, gapHours, maxHours } = NUDGE_LIMITS;
  if (!Array.isArray(raw) || raw.length > max) {
    throw new LeadSettingsError(t('ai.nudgesTooMany', { max }));
  }
  return raw.map((hours, i) => {
    const min = (raw[i - 1] ?? 0) + gapHours;
    if (!Number.isInteger(hours) || hours < min || hours > maxHours) {
      throw new LeadSettingsError(
        t('ai.nudgeHours', { n: i + 1, min, max: maxHours })
      );
    }
    return hours;
  });
}
