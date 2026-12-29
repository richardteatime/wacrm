import { forMember, readBody, readId } from '@/lib/sales/api';
import { payOffer } from '@/lib/sales/write-offers';

type Params = { params: Promise<{ id: string }> };

/** POST /api/offers/:id/paid (agent+): they become a client. */
export async function POST(request: Request, { params }: Params) {
  return forMember('agent', async (member) =>
    payOffer(member, readId((await params).id), await readBody(request))
  );
}
