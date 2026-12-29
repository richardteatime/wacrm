import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  isMemberOf,
  notFound,
  readBody,
  toSalesResponse,
} from '@/lib/sales/api';
import { asFields, InputError } from '@/lib/sales/input';
import {
  declineOffer,
  findOffer,
  markViewed,
  signOffer,
} from '@/lib/sales/offer-page';

type Params = { params: Promise<{ token: string }> };

/**
 * POST /api/offer/:token, for whoever has the link: `{ action: 'view' }`
 * when the page opens, then 'sign' or 'decline'. Answers with the offer as
 * it is afterwards.
 */
export async function POST(request: Request, { params }: Params) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`offer:${ip}`, RATE_LIMITS.offerPage);
  if (!limit.success) return rateLimitResponse(limit);
  try {
    const { token } = await params;
    const db = supabaseAdmin();
    const found = await findOffer(db, token);
    if (!found) throw notFound();

    const body = asFields(await readBody(request));
    if (await isMemberOf(found.offer.account_id)) {
      // One of us having a look: not the client opening it, let alone more.
      if (body.action !== 'view') throw new InputError('previewOnly');
    } else if (body.action === 'view') {
      await markViewed(db, found.offer);
    } else if (body.action === 'decline') {
      await declineOffer(db, found);
    } else {
      await signOffer(db, found, {
        digest: body.digest,
        buyer: body.buyer,
        accepts: body.accepts,
        approves: body.approves,
        ip,
        userAgent: request.headers.get('user-agent')?.slice(0, 300) ?? '',
      });
    }
    const after = await findOffer(db, token);
    return NextResponse.json({ offer: after?.view });
  } catch (err) {
    return toSalesResponse(err);
  }
}
