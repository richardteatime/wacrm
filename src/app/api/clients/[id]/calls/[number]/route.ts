import { forMember, readBody, readId, readNumber } from '@/lib/sales/api';
import { updateCall } from '@/lib/sales/write-clients';

type Params = { params: Promise<{ id: string; number: string }> };

/** PATCH /api/clients/:id/calls/:number (agent+): held, missed, moved. */
export async function PATCH(request: Request, { params }: Params) {
  return forMember('agent', async (member) => {
    const { id, number } = await params;
    const body = await readBody(request);
    return updateCall(member, readId(id), readNumber(number), body);
  });
}
