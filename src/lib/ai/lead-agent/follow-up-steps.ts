import type { SupabaseClient } from '@supabase/supabase-js';
import { getT } from '@/lib/i18n/translate';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';
import { hasOnlyKnownTokens } from '@/lib/whatsapp/template-tokens';

/** One of `ai_configs.followup_steps` (migration 081). */
export interface FollowUpStep {
  /** Hours of silence, all counted from when it began. */
  hours: number;
  template: string;
  language: string;
  /** By variable of the template; may hold tokens. */
  variables: Record<string, string>;
}

export const FOLLOW_UP_LIMITS = {
  max: 3,
  /** Between one and the next, and before the first. */
  gapHours: 12,
  maxHours: 30 * 24,
} as const;

const t = getT('Api');

/** Says what is wrong with the settings, for whoever is saving them. */
export class FollowUpStepError extends Error {}

/**
 * The follow-ups somebody wants to save, checked as if they had to leave
 * now: nobody is there to fix them when they do. Throws `FollowUpStepError`.
 */
export async function parseFollowUpSteps(
  db: SupabaseClient,
  accountId: string,
  raw: unknown
): Promise<FollowUpStep[]> {
  const { max, gapHours, maxHours } = FOLLOW_UP_LIMITS;
  if (!Array.isArray(raw) || raw.length > max) {
    throw new FollowUpStepError(t('ai.followUpsTooMany', { max }));
  }
  const steps: FollowUpStep[] = [];
  for (const [i, item] of raw.entries()) {
    const n = i + 1;
    const min = (steps[i - 1]?.hours ?? 0) + gapHours;
    const hours = item?.hours;
    if (!Number.isInteger(hours) || hours < min || hours > maxHours) {
      throw new FollowUpStepError(
        t('ai.followUpHours', { n, min, max: maxHours })
      );
    }
    const message = await parseTemplate(db, accountId, n, item);
    if (steps.some((step) => step.template === message.template)) {
      throw new FollowUpStepError(t('ai.followUpRepeated', { n }));
    }
    steps.push({ hours, ...message });
  }
  return steps;
}

async function parseTemplate(
  db: SupabaseClient,
  accountId: string,
  n: number,
  item: Record<string, unknown>
): Promise<Omit<FollowUpStep, 'hours'>> {
  const template = String(item.template ?? '');
  const language = String(item.language ?? '');
  const { row } = await resolveTemplateRow(db, accountId, template, language);
  if (row?.language !== language) {
    throw new FollowUpStepError(t('ai.followUpTemplate', { n }));
  }

  const given = (item.variables ?? {}) as Record<string, unknown>;
  const variables: Record<string, string> = {};
  for (const key of extractTemplateVariables(row.body_text)) {
    const text = String(given[key] ?? '').trim();
    if (!text || !hasOnlyKnownTokens(text)) {
      throw new FollowUpStepError(
        t('ai.followUpVariable', { n, variable: `{{${key}}}` })
      );
    }
    variables[key] = text;
  }
  try {
    buildSendComponents(row, { body: Object.values(variables) });
  } catch (err) {
    const message = (err as Error).message;
    throw new FollowUpStepError(t('ai.followUpProblem', { n, message }));
  }
  return { template, language, variables };
}
