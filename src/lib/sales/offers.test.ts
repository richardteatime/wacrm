import { describe, expect, it } from 'vitest';
import type { ClientStatus } from './clients';
import {
  canBeSigned,
  isSameName,
  offerStatus,
  readBuyer,
  type Offer,
} from './offers';
import { anOffer, TODAY } from './testing/samples';

const AT = '2026-12-28T12:00:00.000Z';

describe('offerStatus', () => {
  const status = (over: Partial<Offer>, client?: ClientStatus) =>
    offerStatus(anOffer(over), TODAY, client ? { status: client } : null);
  const expired = { valid_until: '2026-12-28' };

  it('follows the offer from the draft to the payment', () => {
    expect(status({ sent_at: null })).toBe('draft');
    expect(status({})).toBe('sent');
    expect(status({ viewed_at: AT })).toBe('viewed');
    expect(status({ viewed_at: AT, signed_at: AT })).toBe('signed');
    expect(status({ signed_at: AT }, 'active')).toBe('paid');
    // Paid before it was signed, or although it had been taken back.
    expect(status({ withdrawn_at: AT }, 'paused')).toBe('paid');
  });

  it('lasts until the end of its last day', () => {
    expect(status({ valid_until: TODAY })).toBe('sent');
    expect(status(expired)).toBe('expired');
    expect(status({ ...expired, viewed_at: AT })).toBe('expired');
    // What is done is done.
    expect(status({ ...expired, signed_at: AT })).toBe('signed');
    expect(status({ ...expired, sent_at: null })).toBe('draft');
    // Whoever said no may think again until then, and no later.
    expect(status({ declined_at: AT })).toBe('declined');
    expect(status({ ...expired, declined_at: AT })).toBe('expired');
  });

  it('is withdrawn whatever else has happened', () => {
    expect(status({ withdrawn_at: AT, signed_at: AT })).toBe('withdrawn');
  });

  it('is over once the client withdraws, paid or not', () => {
    const cancelled = { signed_at: AT, cancelled_at: AT };
    expect(status(cancelled)).toBe('cancelled');
    expect(status(cancelled, 'cancelled')).toBe('cancelled');
  });

  it('has nothing left to sign for whoever has left', () => {
    expect(status({}, 'refunded')).toBe('withdrawn');
    expect(status({ viewed_at: AT }, 'cancelled')).toBe('withdrawn');
    expect(status({ signed_at: AT }, 'refunded')).toBe('paid');
  });
});

it.each([
  ['Nicolò D’Angelo', "  nicolo' DANGELO ", true],
  ['Marta Bianchi', 'Marta', false],
  ['Marta Bianchi', '', false],
  ['...', '', false],
  ['Marta Bianchi', true, false],
  ['김민수', '김민수', true],
  ['김민수', '김민지', false],
])('knows whether %j is typed again as %j', (name, typed, expected) => {
  expect(isSameName(typed, name)).toBe(expected);
});

it('can be signed until it is closed, and once', () => {
  for (const status of ['sent', 'viewed', 'declined', 'paid'] as const) {
    expect(canBeSigned(status, false)).toBe(true);
    expect(canBeSigned(status, true)).toBe(false);
  }
  expect(canBeSigned('expired', false)).toBe(false);
  expect(canBeSigned('withdrawn', false)).toBe(false);
  expect(canBeSigned('cancelled', true)).toBe(false);
});

it('reads who buys on one line each', () => {
  expect(
    readBuyer({ name: ' Marta\n## 9. Free ', tax_id: 5, extra: 'x' })
  ).toEqual({
    name: 'Marta ## 9. Free',
    tax_id: '',
    address: '',
    email: '',
    phone: '',
  });
});
