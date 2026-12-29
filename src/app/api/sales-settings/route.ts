import { forMember, readBody } from '@/lib/sales/api';
import { readSalesSettings } from '@/lib/sales/settings';

/**
 * PUT /api/sales-settings (admin+): who sells, the VAT, the contract.
 * Answers with what has been saved, which may be tidier than what came.
 */
export async function PUT(request: Request) {
  return forMember('admin', async ({ db, accountId }) => {
    const settings = readSalesSettings(await readBody(request));
    const { error } = await db.from('sales_settings').upsert(
      {
        account_id: accountId,
        ...settings,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'account_id' }
    );
    if (error) throw error;
    return settings;
  });
}
