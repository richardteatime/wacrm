import { forMember, notFound, readBody, readId } from '@/lib/sales/api';
import { readPackage } from '@/lib/sales/packages';

type Params = { params: Promise<{ id: string }> };

// Offers and clients keep the package as it was: neither of these touches
// what has already been sold.

/** PUT /api/packages/:id (admin+) */
export async function PUT(request: Request, { params }: Params) {
  return forMember('admin', async ({ db, accountId }) => {
    const id = readId((await params).id);
    const values = readPackage(await readBody(request));
    const { data, error } = await db
      .from('packages')
      .update({ ...values, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id');
    if (error) throw error;
    if (data.length === 0) throw notFound();
  });
}

/** DELETE /api/packages/:id (admin+) */
export async function DELETE(_request: Request, { params }: Params) {
  return forMember('admin', async ({ db, accountId }) => {
    const { error } = await db
      .from('packages')
      .delete()
      .eq('id', readId((await params).id))
      .eq('account_id', accountId);
    if (error) throw error;
  });
}
