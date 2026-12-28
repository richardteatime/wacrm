import type { SupabaseClient } from '@supabase/supabase-js';
import { getT } from '@/lib/i18n/translate';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder';
import { hasOnlyKnownTokens } from '@/lib/whatsapp/template-tokens';
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators';
import type { LeadTemplate } from './messages';
import { LeadSettingsError } from './settings-error';

/** A template chosen in the settings, for the agent to send by itself. */
export type SavedTemplate = Required<LeadTemplate>;

/**
 * The template somebody wants to save, checked as if it had to leave now:
 * nobody is there to fix it when it does. `what` it is for goes in front of
 * the problem. Throws `LeadSettingsError`.
 */
export async function parseSavedTemplate(
  db: SupabaseClient,
  accountId: string,
  what: string,
  raw: unknown
): Promise<SavedTemplate> {
  const t = getT('Api');
  const item = (raw ?? {}) as Record<string, unknown>;
  const template = String(item.template ?? '');
  const language = String(item.language ?? '');
  const { row } = await resolveTemplateRow(db, accountId, template, language);
  if (row?.language !== language) {
    throw new LeadSettingsError(t('ai.templateMissing', { what }));
  }

  const given = (item.variables ?? {}) as Record<string, unknown>;
  const variables: Record<string, string> = {};
  for (const key of extractTemplateVariables(row.body_text)) {
    const text = String(given[key] ?? '').trim();
    if (!text || !hasOnlyKnownTokens(text)) {
      throw new LeadSettingsError(
        t('ai.templateVariable', { what, variable: `{{${key}}}` })
      );
    }
    variables[key] = text;
  }
  try {
    buildSendComponents(row, { body: Object.values(variables) });
  } catch (err) {
    const message = (err as Error).message;
    throw new LeadSettingsError(t('ai.templateProblem', { what, message }));
  }
  return { template, language, variables };
}
