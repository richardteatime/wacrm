import { forMember, readBody, readId } from '@/lib/sales/api';
import { undoClient, updateClient } from '@/lib/sales/write-clients';

type Params = { params: Promise<{ id: string }> };

/** PATCH /api/clients/:id (agent+): only what changes. */
export async function PATCH(request: Request, { params }: Params) {
  return forMember('agent', async (member) =>
    updateClient(member, readId((await params).id), await readBody(request))
  );
}

/** DELETE /api/clients/:id (admin+): they had not paid after all. */
export async function DELETE(_request: Request, { params }: Params) {
  return forMember('admin', async (member) =>
    undoClient(member, readId((await params).id))
  );
}
