import { forMember, readBody } from '@/lib/sales/api';
import { createOffer } from '@/lib/sales/write-offers';

/** POST /api/offers (agent+): a draft for a contact. */
export async function POST(request: Request) {
  return forMember('agent', async (member) =>
    createOffer(member, await readBody(request))
  );
}
