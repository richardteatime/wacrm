import { addDays, type Day } from './days';

/** An instalment, without VAT. */
export interface Installment {
  number: number;
  amount_cents: number;
  due_on: Day;
}

export interface ClientPayment extends Installment {
  paid_on: Day | null;
}

/** One after the other, in days. */
export const INSTALLMENT_DAYS = 30;
export const MAX_INSTALLMENTS = 12;
/** What people can choose from. */
export const INSTALLMENT_CHOICES = [1, 2, 3, 4, 6, MAX_INSTALLMENTS];

/** Whole amounts, and what is left over goes to the last one. */
export function splitPrice(cents: number, count: number): number[] {
  const each = Math.floor(cents / count / 100) * 100;
  return Array.from({ length: count }, (_, i) =>
    i < count - 1 ? each : cents - each * (count - 1)
  );
}

/** The first is due at once. */
export function planPayments(
  cents: number,
  count: number,
  start: Day
): Installment[] {
  return splitPrice(cents, count).map((amount_cents, i) => ({
    number: i + 1,
    amount_cents,
    due_on: addDays(start, i * INSTALLMENT_DAYS),
  }));
}

export interface PaymentSummary {
  paid: number;
  total: number;
  /** The first one still to be paid. */
  next: ClientPayment | null;
  /** Those whose day has passed. */
  late: ClientPayment[];
}

export function summarizePayments(
  payments: ClientPayment[],
  today: Day
): PaymentSummary {
  const open = payments
    .filter((payment) => !payment.paid_on)
    .sort((a, b) => a.due_on.localeCompare(b.due_on) || a.number - b.number);
  return {
    paid: payments.length - open.length,
    total: payments.length,
    next: open[0] ?? null,
    late: open.filter((payment) => payment.due_on < today),
  };
}
