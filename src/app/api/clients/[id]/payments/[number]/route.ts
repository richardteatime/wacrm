import { forMember, readBody, readId, readNumber } from '@/lib/sales/api';
import { updatePayment } from '@/lib/sales/write-clients';

type Params = { params: Promise<{ id: string; number: string }> };

/** PATCH /api/clients/:id/payments/:number (agent+): paid, or due when. */
export async function PATCH(request: Request, { params }: Params) {
  return forMember('agent', async (member) => {
    const { id, number } = await params;
    const body = await readBody(request);
    return updatePayment(member, readId(id), readNumber(number), body);
  });
}
