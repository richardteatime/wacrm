import { randomUUID } from 'node:crypto';

// Test-only in-memory stand-in for the service-role Supabase client used
// by the lead intake and lead agent paths. It implements only the query
// shapes those paths use and enforces the same database rules as the real
// schema:
//   - UNIQUE contacts (account, phone), contact_tags (contact, tag),
//     lead_intakes (account, external id), and the partial UNIQUE
//     deals (lead_intake_id) from migration 072;
//   - the 068 trigger: a deal's stage belongs to its pipeline, and the
//     pipeline to the deal's account;
//   - the 072 trigger: a deal's lead intake belongs to the deal's account;
//   - migration 076: UNIQUE notifications (user, lead intake) with NULLs
//     never colliding, and lead_intake_id referencing an existing intake;
//   - migration 080: UNIQUE appointments (contact, time) unless cancelled;
//   - migration 088: the UNIQUE keys of offers, clients and what they hold.
// Tests therefore assert database effects, not mock call counts.

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };

const UNIQUE_KEYS: Record<string, string[]> = {
  contacts: ['account_id', 'phone_normalized'],
  contact_tags: ['contact_id', 'tag_id'],
  lead_intakes: ['account_id', 'external_id'],
  deals: ['lead_intake_id'],
  notifications: ['user_id', 'lead_intake_id'],
  ai_lead_states: ['conversation_id'],
  sales_settings: ['account_id'],
  offers: ['account_id', 'number'],
  clients: ['offer_id'],
  client_calls: ['client_id', 'number'],
  client_payments: ['client_id', 'number'],
};

/** Columns whose NULL never collides (partial unique index / NULLS DISTINCT). */
const NULLABLE_UNIQUE: Record<string, string> = {
  deals: 'lead_intake_id',
  notifications: 'lead_intake_id',
};

export class FakeLeadDb {
  tables: Record<string, Row[]>;
  /** Every insert attempt, successful or rejected. */
  insertAttempts: string[] = [];
  /** Every update and delete statement, by table. */
  updateAttempts: string[] = [];
  deleteAttempts: string[] = [];
  /** Optional hook run before an insert into a table is applied. */
  beforeInsert: ((table: string) => void | Promise<void>) | null = null;
  /** Remaining injected failures per table (simulated outage). */
  failInserts: Record<string, number> = {};
  /** Postgres functions, by name: what `rpc()` runs. */
  functions: Record<string, (args: Row) => unknown> = {};

  constructor(seed: { accountId: string; ownerId: string }) {
    this.tables = {
      accounts: [{ id: seed.accountId, owner_user_id: seed.ownerId }],
      whatsapp_config: [],
      contacts: [],
      tags: [],
      contact_tags: [],
      lead_intakes: [],
      pipelines: [],
      pipeline_stages: [],
      deals: [],
      messages: [],
      meta_lead_ads_configs: [],
      profiles: [],
      notifications: [],
      conversations: [],
      flow_runs: [],
      ai_configs: [],
      ai_lead_states: [],
      ai_turn_jobs: [],
      ai_knowledge_documents: [],
      message_templates: [],
      broadcast_recipients: [],
      appointments: [],
      packages: [],
      sales_settings: [],
      offers: [],
      clients: [],
      client_payments: [],
      client_calls: [],
    };
  }

  from(table: string) {
    if (!(table in this.tables)) throw new Error(`unexpected table ${table}`);
    return new FakeQuery(this, table);
  }

  async rpc(name: string, args: Row): Promise<{ data: unknown; error: unknown }> {
    if (!(name in this.functions)) throw new Error(`unexpected function ${name}`);
    return { data: this.functions[name](args), error: null };
  }

  counts(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.tables).map(([k, v]) => [k, v.length]));
  }

  rawInsert(table: string, row: Row): Row {
    const full: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...row };
    if (table === 'appointments') full.status ??= 'requested';
    if (table === 'contacts') {
      full.phone_normalized = String(full.phone ?? '').replace(/\D/g, '');
    }
    this.tables[table].push(full);
    return full;
  }

  /** Database rule checks applied to every insert, as triggers would. */
  check(table: string, row: Row): DbError | null {
    const keys = UNIQUE_KEYS[table];
    if (keys) {
      const nullable = NULLABLE_UNIQUE[table];
      const candidate =
        table === 'contacts'
          ? { ...row, phone_normalized: String(row.phone ?? '').replace(/\D/g, '') }
          : row;
      const skip = nullable !== undefined && (candidate[nullable] ?? null) === null;
      if (!skip && this.tables[table].some((e) => keys.every((k) => e[k] === candidate[k]))) {
        return { code: '23505', message: `duplicate key on ${table}` };
      }
    }
    if (
      table === 'appointments' &&
      row.status !== 'cancelled' &&
      this.tables.appointments.some(
        (a) => a.status !== 'cancelled' && a.contact_id === row.contact_id && a.starts_at === row.starts_at
      )
    ) {
      return { code: '23505', message: 'duplicate key on appointments' };
    }
    if (table === 'deals') {
      const stageOk = this.tables.pipeline_stages.some(
        (s) =>
          s.id === row.stage_id &&
          s.pipeline_id === row.pipeline_id &&
          this.tables.pipelines.some((p) => p.id === row.pipeline_id && p.account_id === row.account_id)
      );
      if (!stageOk) return { code: '23514', message: 'deal stage outside pipeline/account' };
      if (row.lead_intake_id) {
        const intakeOk = this.tables.lead_intakes.some(
          (i) => i.id === row.lead_intake_id && i.account_id === row.account_id
        );
        if (!intakeOk) return { code: '23514', message: 'deal lead intake outside account' };
      }
    }
    if (table === 'notifications') {
      const types = [
        'conversation_assigned',
        'lead_received',
        'lead_qualified',
        'lead_needs_human',
        'lead_wrote_again',
        'opted_out_wrote_again',
        'ai_stopped',
        'daily_limit_reached',
        'appointment_booked',
        'appointment_cancelled',
        'offer_viewed',
        'offer_signed',
        'offer_declined',
        'offer_cancelled',
        'delivery_due',
        'delivery_late',
        'payment_late',
      ];
      if (!types.includes(String(row.type))) {
        return { code: '23514', message: 'notification type not allowed' };
      }
      if (row.lead_intake_id && !this.tables.lead_intakes.some((i) => i.id === row.lead_intake_id)) {
        return { code: '23503', message: 'notification lead intake missing' };
      }
    }
    return null;
  }
}

/** A column, or one of an embedded row: `broadcasts.account_id`. */
function cell(row: Row, column: string): unknown {
  return column.split('.').reduce<unknown>((value, key) => (value as Row | null)?.[key], row) ?? null;
}

function matchesIlike(value: unknown, pattern: string): boolean {
  const inner = pattern.replace(/^"|"$/g, '');
  const re = new RegExp(
    '^' +
      inner
        .split('')
        .map((c) => (c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$',
    'i'
  );
  return typeof value === 'string' && re.test(value);
}

class FakeQuery implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: ((r: Row) => boolean)[] = [];
  private insertRows: Row[] | null = null;
  private ignoreDuplicates = false;
  private merge = false;
  private counting = false;
  private sort: { column: string; ascending: boolean } | null = null;
  private deleting = false;
  private updateValues: Row | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private rangeFrom = 0;
  private rangeTo = Number.POSITIVE_INFINITY;

  constructor(
    private db: FakeLeadDb,
    private table: string
  ) {}

  select(_columns?: string, options: { count?: 'exact'; head?: boolean } = {}) {
    if (options.count) this.counting = true;
    return this;
  }
  /** A list is compared as Postgres writes it: `{"a","b"}`. */
  eq(column: string, value: unknown) {
    this.filters.push((r) => {
      const actual = cell(r, column);
      return (
        (Array.isArray(actual) ? `{${actual.map((v) => JSON.stringify(v)).join(',')}}` : actual) === value
      );
    });
    return this;
  }
  neq(column: string, value: unknown) {
    this.filters.push((r) => cell(r, column) !== null && cell(r, column) !== value);
    return this;
  }
  is(column: string, value: null) {
    this.filters.push((r) => cell(r, column) === value);
    return this;
  }
  not(column: string, _operator: 'is', value: null) {
    this.filters.push((r) => cell(r, column) !== value);
    return this;
  }
  /** `column.is.null`, `column.eq.value` and `column.neq.value`, comma separated. */
  or(conditions: string) {
    const tests = conditions.split(',').map((condition) => {
      const [column, operator, ...rest] = condition.split('.');
      const value = rest.join('.');
      return (r: Row) => {
        const actual = cell(r, column);
        if (operator === 'is') return actual === null;
        if (operator === 'eq') return actual === value;
        if (operator === 'neq') return actual !== null && actual !== value;
        throw new Error(`unexpected operator ${operator}`);
      };
    });
    this.filters.push((r) => tests.some((test) => test(r)));
    return this;
  }
  gte(column: string, value: string) {
    this.filters.push((r) => String(r[column]) >= value);
    return this;
  }
  lt(column: string, value: string) {
    this.filters.push((r) => cell(r, column) !== null && String(cell(r, column)) < value);
    return this;
  }
  lte(column: string, value: string) {
    this.filters.push((r) => cell(r, column) !== null && String(cell(r, column)) <= value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((r) => values.includes(cell(r, column)));
    return this;
  }
  ilike(column: string, pattern: string) {
    return this.ilikeAnyOf(column, [pattern.replace(/\\(.)/g, '$1')]);
  }
  ilikeAnyOf(column: string, patterns: string[]) {
    this.filters.push((r) => patterns.some((p) => matchesIlike(r[column], p)));
    return this;
  }
  order(column: string, { ascending = true }: { ascending?: boolean } = {}) {
    this.sort ??= { column, ascending };
    return this;
  }
  limit(count: number) {
    this.rangeTo = this.rangeFrom + count - 1;
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.insertRows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  /** On a duplicate key: skipped with `ignoreDuplicates`, else merged. */
  upsert(rows: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.insertRows = Array.isArray(rows) ? rows : [rows];
    this.ignoreDuplicates = options.ignoreDuplicates === true;
    this.merge = !this.ignoreDuplicates;
    return this;
  }
  delete() {
    this.deleting = true;
    return this;
  }
  /** Plain column update of every filtered row (no unique re-check). */
  update(values: Row) {
    this.updateValues = values;
    return this;
  }
  maybeSingle() {
    this.mode = 'maybe';
    return this.exec();
  }
  single() {
    this.mode = 'single';
    return this.exec();
  }
  then<T1 = { data: unknown; error: unknown }, T2 = never>(
    onfulfilled?: ((value: { data: unknown; error: unknown }) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): PromiseLike<T1 | T2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  private async exec(): Promise<{ data: unknown; error: unknown; count?: number }> {
    // Yield once so concurrent requests interleave at every query.
    await Promise.resolve();
    if (this.insertRows) return this.execInsert(this.insertRows);
    if (this.updateValues) {
      this.db.updateAttempts.push(this.table);
      const updated = this.db.tables[this.table].filter((r) => this.filters.every((f) => f(r)));
      for (const row of updated) Object.assign(row, this.updateValues);
      return this.shape(updated);
    }
    if (this.deleting) {
      this.db.deleteAttempts.push(this.table);
      const table = this.db.tables[this.table];
      const removed = table.filter((r) => this.filters.every((f) => f(r)));
      this.db.tables[this.table] = table.filter((r) => !removed.includes(r));
      return { data: null, error: null };
    }
    const rows = this.db.tables[this.table].filter((r) => this.filters.every((f) => f(r)));
    if (this.counting) return { data: null, error: null, count: rows.length };
    if (this.sort) {
      const { column, ascending } = this.sort;
      const key = (r: Row) => String(r[column] ?? '');
      rows.sort((a, b) => key(a).localeCompare(key(b)) * (ascending ? 1 : -1));
    }
    return this.shape(rows.slice(this.rangeFrom, this.rangeTo + 1));
  }

  private async execInsert(rows: Row[]) {
    this.db.insertAttempts.push(this.table);
    await this.db.beforeInsert?.(this.table);
    if ((this.db.failInserts[this.table] ?? 0) > 0) {
      this.db.failInserts[this.table] -= 1;
      return { data: null, error: { code: '08006', message: `simulated outage on ${this.table}` } };
    }
    const accepted: Row[] = [];
    for (const row of rows) {
      const error = this.db.check(this.table, row);
      if (error && this.ignoreDuplicates && error.code === '23505') continue;
      if (error && this.merge && error.code === '23505') {
        const keys = UNIQUE_KEYS[this.table];
        const existing = this.db.tables[this.table].find((e) => keys.every((k) => e[k] === row[k]));
        Object.assign(existing!, row);
        continue;
      }
      if (error) return { data: null, error };
      accepted.push(row);
    }
    const inserted = accepted.map((r) => this.db.rawInsert(this.table, r));
    return this.shape(inserted);
  }

  private shape(rows: Row[]) {
    if (this.mode === 'many') return { data: rows, error: null };
    if (this.mode === 'single' && rows.length !== 1) {
      return { data: null, error: { code: 'PGRST116', message: 'not single' } };
    }
    return { data: rows[0] ?? null, error: null };
  }
}
