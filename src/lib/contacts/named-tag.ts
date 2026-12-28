import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveAuditUserId } from '@/lib/api/v1/contacts';
import { resolveImportTagIds } from './resolve-import-tags';
import { addContactTagAndDispatch } from './tag-events';
import { removeContactTag } from './tag-write';

// Tags the CRM puts on by itself. Known by name, so that people can use
// them in filters and automations; created the first time they are needed.

/** Starts `tag_added` automations, once: a second time does nothing. */
export async function addNamedTag(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; name: string }
): Promise<void> {
  const { accountId, contactId, name } = args;
  const { tagIdByKey } = await resolveImportTagIds(db, {
    accountId,
    userId: await resolveAuditUserId(db, accountId),
    tagNames: [name],
    canCreateTags: true,
  });
  const tagId = tagIdByKey.get(name.toLowerCase());
  if (!tagId) throw new Error(`tag could not be resolved: ${name}`);
  await addContactTagAndDispatch({ db, accountId, contactId, tagId });
}

export async function removeNamedTags(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; names: string[] }
): Promise<void> {
  const { accountId, contactId, names } = args;
  const { tagIdByKey } = await resolveImportTagIds(db, {
    accountId,
    userId: '', // only read when a tag is created
    tagNames: names,
    canCreateTags: false,
  });
  for (const tagId of tagIdByKey.values()) {
    await removeContactTag(db, { accountId, contactId, tagId });
  }
}
