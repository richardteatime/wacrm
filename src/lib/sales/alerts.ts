import type { SupabaseClient } from '@supabase/supabase-js';
import { zonedDayKey } from '@/lib/ai/usage-days';
import { minutesInTimeZone } from '@/lib/automations/time-of-day';
import { alertAboutContact } from '@/lib/notifications/contact-alert';
import { usableTimeZone } from '@/lib/whatsapp/sending-rules';
import type { CallRecord, Client } from './clients';
import { longDay, type Day } from './days';
import { deliveryClock } from './delivery';
import { formatCents, withVat } from './money';
import { summarizePayments, type ClientPayment } from './payments';

// What the team hears about its clients without looking: a delivery due in
// two days, one that is late, an instalment nobody has paid.

export const SOON_DAYS = 2;
/** Not at midnight, when the day changes. */
const FROM_MINUTES = 9 * 60;

export interface ClientAlert {
  type: 'delivery_due' | 'delivery_late' | 'payment_late';
  /** Told once each. A deadline that moves is another one. */
  key: string;
  detail: string;
}

interface Terms {
  currency: string;
  vat_rate: number;
}

export function clientAlerts(
  client: Client,
  records: CallRecord[],
  payments: ClientPayment[],
  terms: Terms,
  today: Day
): ClientAlert[] {
  const alerts: ClientAlert[] = [];
  const clock = deliveryClock(client, records, today);
  const isSoon = clock.state === 'running' && clock.left <= SOON_DAYS;
  if (isSoon || clock.state === 'late') {
    const type = isSoon ? 'delivery_due' : 'delivery_late';
    const what = client.package.delivery || client.package.name;
    alerts.push({
      type,
      key: `${type}:${clock.due}`,
      detail: `${what} · ${longDay(clock.due)}`,
    });
  }
  for (const payment of summarizePayments(payments, today).late) {
    const { number, amount_cents, due_on } = payment;
    const amount = withVat(amount_cents, terms.vat_rate);
    alerts.push({
      type: 'payment_late',
      key: `payment_late:${number}:${due_on}`,
      detail: `${formatCents(amount, terms.currency)} · ${longDay(due_on)}`,
    });
  }
  return alerts.filter(({ key }) => !client.alerts.includes(key));
}

const TITLE: Record<ClientAlert['type'], string> = {
  delivery_due: 'Delivery due soon',
  delivery_late: 'Delivery late',
  payment_late: 'Instalment not paid',
};

const COLUMNS =
  '*, account:accounts(time_zone), offer:offers(currency, vat_rate), ' +
  'calls:client_calls(number, starts_at, status, closed_on, notes), ' +
  'payments:client_payments(number, amount_cents, due_on, paid_on)';

type LoadedClient = Client & {
  account: { time_zone: string | null } | null;
  offer: Terms;
  calls: CallRecord[];
  payments: ClientPayment[];
};

/** Run every minute; each thing is told once. Returns how many were. */
export async function remindAboutClients(
  db: SupabaseClient,
  now: Date = new Date()
): Promise<number> {
  const { data, error } = await db
    .from('clients')
    .select(COLUMNS)
    .eq('status', 'active')
    // There is a limit to how many come at once: the oldest can do without.
    .order('started_on', { ascending: false });
  if (error) throw error;

  let told = 0;
  for (const client of data as unknown as LoadedClient[]) {
    const timeZone = usableTimeZone(client.account?.time_zone);
    if (minutesInTimeZone(now, timeZone) < FROM_MINUTES) continue;
    const alerts = clientAlerts(
      client,
      client.calls,
      client.payments,
      { ...client.offer, vat_rate: Number(client.offer.vat_rate) },
      zonedDayKey(now, timeZone)
    );
    if (alerts.length === 0) continue;

    // Written down first: another run may be at the same client.
    const known = client.alerts;
    const { data: mine, error: markErr } = await db
      .from('clients')
      .update({ alerts: [...known, ...alerts.map(({ key }) => key)] })
      .eq('id', client.id)
      .eq('alerts', `{${known.map((key) => `"${key}"`).join(',')}}`)
      .select('id');
    if (markErr) throw markErr;
    if (mine.length === 0) continue;

    for (const { type, detail } of alerts) {
      await alertAboutContact(db, {
        accountId: client.account_id,
        contactId: client.contact_id,
        client: { id: client.id, name: client.name },
        type,
        title: TITLE[type],
        detail,
      });
      told++;
    }
  }
  return told;
}
