import type { SupabaseClient } from '@supabase/supabase-js';
import { removeNamedTags } from '@/lib/contacts/named-tag';
import { loadSalesAccount } from './account';
import { notFound, type Member } from './api';
import {
  CLIENT_STATUSES,
  isOver,
  type CallRecord,
  type CallStatus,
  type Client,
} from './clients';
import type { Day } from './days';
import {
  asFields,
  InputError,
  readDay,
  readInstant,
  readInteger,
  readLink,
  readPastDay,
  readText,
} from './input';
import { CLIENT_TAG } from './write-offers';

// What people note down on a client. Each request says only what changes.

const CALL_STATUSES: readonly CallStatus[] = ['open', 'held', 'missed'];

async function loadClient(
  { db, accountId }: Member,
  id: string
): Promise<Client & { deal_id: string | null }> {
  const { data, error } = await db
    .from('clients')
    .select('*')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw notFound();
  return data;
}

function readOneOf<T extends string>(value: unknown, known: readonly T[]): T {
  const found = known.find((one) => one === value);
  if (!found) throw new InputError('unknownStatus');
  return found;
}

/** Whether they have withdrawn from the contract, and there is no way back. */
async function hasWithdrawn(
  { db }: Member,
  { offer_id }: Client
): Promise<boolean> {
  const { data, error } = await db
    .from('offers')
    .select('cancelled_at')
    .eq('id', offer_id)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data?.cancelled_at);
}

const pastDayOrNone = (value: unknown, today: Day) =>
  value === null ? null : readPastDay(value, today);

export async function updateClient(
  member: Member,
  id: string,
  body: unknown
): Promise<void> {
  const { db, accountId } = member;
  const fields = asFields(body);
  const [client, { today }] = await Promise.all([
    loadClient(member, id),
    loadSalesAccount(db, accountId),
  ]);

  const changes: Partial<Client> = {};
  if ('access' in fields) {
    changes.accesses = withAccess(client, fields, today);
  }
  if ('delay_days' in fields) {
    changes.delay_days = readInteger(fields.delay_days, {
      min: 0,
      max: 365,
      key: 'delayDays',
    });
  }
  if ('delivered_on' in fields) {
    changes.delivered_on = pastDayOrNone(fields.delivered_on, today);
  }
  if ('delivery_url' in fields) {
    changes.delivery_url = readLink(fields.delivery_url, 'deliveryLink');
  }
  if ('launched_on' in fields) {
    changes.launched_on = pastDayOrNone(fields.launched_on, today);
  }
  if ('status' in fields) {
    changes.status = readOneOf(fields.status, CLIENT_STATUSES);
    if (!isOver(changes.status) && (await hasWithdrawn(member, client))) {
      throw new InputError('clientWithdrew', undefined, 409);
    }
  }
  if ('notes' in fields) {
    changes.notes = readText(fields.notes, 5000) || null;
  }

  const { error } = await db
    .from('clients')
    .update({ ...changes, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw error;
}

/** `{ access: "Shopify", given_on: "2026-12-29" }`, or null to take it back. */
function withAccess(
  { package: { accesses: needed }, accesses: given }: Client,
  { access, given_on }: Record<string, unknown>,
  today: Day
): Client['accesses'] {
  const name = needed.find((one) => one === access);
  if (!name) throw notFound();
  const accesses = { ...given };
  const day = pastDayOrNone(given_on, today);
  if (day) accesses[name] = day;
  else delete accesses[name];
  return accesses;
}

export async function updateCall(
  member: Member,
  id: string,
  number: number,
  body: unknown
): Promise<void> {
  const { db, accountId } = member;
  const fields = asFields(body);
  const [client, { today }, found] = await Promise.all([
    loadClient(member, id),
    loadSalesAccount(db, accountId),
    db
      .from('client_calls')
      .select('number, starts_at, status, closed_on, notes')
      .eq('client_id', id)
      .eq('number', number)
      .maybeSingle(),
  ]);
  if (!client.package.calls[number - 1]) throw notFound();
  if (found.error) throw found.error;

  const before = found.data as CallRecord | null;
  const status =
    'status' in fields
      ? readOneOf(fields.status, CALL_STATUSES)
      : (before?.status ?? 'open');
  const closedOn =
    'closed_on' in fields
      ? readPastDay(fields.closed_on, today)
      : (before?.closed_on ?? today);
  const { error } = await db.from('client_calls').upsert(
    {
      client_id: id,
      number,
      account_id: accountId,
      status,
      closed_on: status === 'open' ? null : closedOn,
      starts_at:
        'starts_at' in fields
          ? readInstant(fields.starts_at)
          : (before?.starts_at ?? null),
      notes:
        'notes' in fields
          ? readText(fields.notes, 5000) || null
          : (before?.notes ?? null),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'client_id,number' }
  );
  if (error) throw error;
}

export async function updatePayment(
  { db, accountId }: Member,
  id: string,
  number: number,
  body: unknown
): Promise<void> {
  const fields = asFields(body);
  const { today } = await loadSalesAccount(db, accountId);
  const { data, error } = await db
    .from('client_payments')
    .update({
      ...('paid_on' in fields && {
        paid_on: pastDayOrNone(fields.paid_on, today),
      }),
      ...('due_on' in fields && { due_on: readDay(fields.due_on, 'day') }),
    })
    .eq('client_id', id)
    .eq('account_id', accountId)
    .eq('number', number)
    .select('number');
  if (error) throw error;
  if (data.length === 0) throw notFound();
}

/**
 * They had not paid after all. The offer goes back to where it was, and so
 * does their deal.
 */
export async function undoClient(member: Member, id: string): Promise<void> {
  const { db, accountId } = member;
  const client = await loadClient(member, id);
  const gone = await db.from('clients').delete().eq('id', id);
  if (gone.error) throw gone.error;

  if (client.deal_id) {
    const { error } = await db
      .from('deals')
      .update({ status: 'open' })
      .eq('id', client.deal_id)
      // Lost, with whoever withdrew from the contract.
      .eq('status', 'won');
    if (error) throw error;
  }
  const contactId = client.contact_id;
  if (contactId) await dropClientTag(db, { accountId, contactId });
}

/** Unless they are still a client with another offer. */
export async function dropClientTag(
  db: SupabaseClient,
  { accountId, contactId }: { accountId: string; contactId: string }
): Promise<void> {
  const { data, error } = await db
    .from('clients')
    .select('status')
    .eq('contact_id', contactId);
  if (error) throw error;
  if (data.some(({ status }) => !isOver(status))) return;
  await removeNamedTags(db, { accountId, contactId, names: [CLIENT_TAG] });
}
