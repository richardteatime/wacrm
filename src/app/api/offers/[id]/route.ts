import { forMember, readBody, readId } from '@/lib/sales/api';
import { asFields } from '@/lib/sales/input';
import {
  deleteDraft,
  editOffer,
  markOfferSent,
  markReceiptSent,
  withdrawOffer,
} from '@/lib/sales/write-offers';

type Params = { params: Promise<{ id: string }> };

/**
 * PATCH /api/offers/:id (agent+): `{ action: 'sent' }` once they have the
 * link, `{ action: 'withdraw', signed }`, `{ action: 'receipt' }` once they
 * have the one of their withdrawal, or the whole offer again to change it.
 */
export async function PATCH(request: Request, { params }: Params) {
  return forMember('agent', async (member) => {
    const id = readId((await params).id);
    const body = await readBody(request);
    const { action } = asFields(body);
    if (action === 'sent') return markOfferSent(member, id);
    if (action === 'withdraw') return withdrawOffer(member, id, body);
    if (action === 'receipt') return markReceiptSent(member, id);
    return editOffer(member, id, body);
  });
}

/** DELETE /api/offers/:id (agent+): a draft only. */
export async function DELETE(_request: Request, { params }: Params) {
  return forMember('agent', async (member) =>
    deleteDraft(member, readId((await params).id))
  );
}
