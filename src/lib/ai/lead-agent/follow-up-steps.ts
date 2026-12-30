import type { SupabaseClient } from '@supabase/supabase-js';
import { getT } from '@/lib/i18n/translate';
import { parseSavedTemplate, type SavedTemplate } from './saved-template';
import { LeadSettingsError } from './settings-error';

/** One of `ai_configs.followup_steps` (migration 081). */
export interface FollowUpStep extends SavedTemplate {
  /** Hours of silence, all counted from when it began. */
  hours: number;
}

export const FOLLOW_UP_LIMITS = {
  max: 5,
  /** Between one and the next, and before the first. */
  gapHours: 12,
  maxHours: 30 * 24,
} as const;

const t = getT('Api');

/** The follow-ups somebody wants to save. Throws `LeadSettingsError`. */
export async function parseFollowUpSteps(
  db: SupabaseClient,
  accountId: string,
  raw: unknown
): Promise<FollowUpStep[]> {
  const { max, gapHours, maxHours } = FOLLOW_UP_LIMITS;
  if (!Array.isArray(raw) || raw.length > max) {
    throw new LeadSettingsError(t('ai.followUpsTooMany', { max }));
  }
  const steps: FollowUpStep[] = [];
  for (const [i, item] of raw.entries()) {
    const n = i + 1;
    const min = (steps[i - 1]?.hours ?? 0) + gapHours;
    const hours = item?.hours;
    if (!Number.isInteger(hours) || hours < min || hours > maxHours) {
      throw new LeadSettingsError(
        t('ai.followUpHours', { n, min, max: maxHours })
      );
    }
    const what = t('ai.followUp', { n });
    const message = await parseSavedTemplate(db, accountId, what, item);
    if (steps.some((step) => step.template === message.template)) {
      throw new LeadSettingsError(t('ai.followUpRepeated', { n }));
    }
    steps.push({ hours, ...message });
  }
  return steps;
}
