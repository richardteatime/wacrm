import { describe, expect, it } from 'vitest';
import { addDays } from './days';
import { anOffer } from './testing/samples';
import {
  lastWithdrawalDay,
  refundDay,
  withdrawalReceipt,
  withdrawalStatement,
} from './withdrawal';

describe('the last day to withdraw', () => {
  it.each([
    ['2026-12-29', '2027-01-12'],
    // Boxing Day is a Saturday, and then it is Sunday.
    ['2026-12-12', '2026-12-28'],
    // Epiphany.
    ['2026-12-23', '2027-01-07'],
  ])('of what is signed on %s is %s', (signedOn, last) => {
    expect(lastWithdrawalDay(signedOn, 14)).toBe(last);
  });

  it.each(['2026-04-05', '2027-03-28', '2028-04-16', '2038-04-25'])(
    'is never the Monday after Easter, %s',
    (easter) => {
      expect(lastWithdrawalDay(addDays(easter, -13), 14)).toBe(
        addDays(easter, 2)
      );
    }
  );

  it('is not there where nobody may', () => {
    expect(lastWithdrawalDay('2026-12-29', 0)).toBeNull();
  });
});

it('gives two weeks to refund them, on the clock of the account', () => {
  const at = '2026-12-29T23:30:00.000Z';
  expect(refundDay(at, 'Europe/Rome')).toBe('2027-01-13');
  expect(refundDay(at, 'UTC')).toBe('2027-01-12');
});

it('says who withdraws from what, and in the receipt also when', () => {
  const statement = withdrawalStatement(
    anOffer(),
    'Marta Bianchi',
    '2026-12-28'
  );
  expect(statement).toBe(
    'I, Marta Bianchi, withdraw from the contract of offer 2026-007 (Shop), signed on December 28, 2026.'
  );
  const receipt = withdrawalReceipt(
    {
      cancelled_at: '2026-12-29T23:30:05.000Z',
      cancellation: { statement, reply_to: '', ip: '', user_agent: '' },
    },
    'Europe/Rome'
  );
  expect(receipt).toContain(`“${statement}”`);
  expect(receipt).toMatch(/December 30, 2026 at 12:30:05.AM GMT\+1/);
});
