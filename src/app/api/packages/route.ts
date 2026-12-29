import { forMember, readBody } from '@/lib/sales/api';
import { readPackage } from '@/lib/sales/packages';

/** POST /api/packages (admin+): one more thing to sell. */
export async function POST(request: Request) {
  return forMember('admin', async ({ db, accountId }) => {
    const values = readPackage(await readBody(request));
    const last = await db
      .from('packages')
      .select('position')
      .eq('account_id', accountId)
      .order('position', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (last.error) throw last.error;
    const { data, error } = await db
      .from('packages')
      .insert({
        account_id: accountId,
        position: last.data ? last.data.position + 1 : 0,
        ...values,
      })
      .select('id')
      .single();
    if (error) throw error;
    return data;
  });
}
