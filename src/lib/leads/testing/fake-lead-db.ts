import { randomUUID } from 'node:crypto';

// Test-only in-memory stand-in for the service-role Supabase client used
// by the lead intake paths. It implements only the query shapes those
// paths use and enforces the same database rules as the real schema:
//   - UNIQUE contacts (account, phone), contact_tags (contact, tag),
//     lead_intakes (account, external id), and the partial UNIQUE
//     deals (lead_intake_id) from migration 072;
//   - the 068 trigger: a deal's stage belongs to its pipeline, and the
//     pipeline to the deal's account;
//   - the 072 trigger: a deal's lead intake belongs to the deal's account;
//   - migration 076: UNIQUE notifications (user, lead intake) with NULLs
//     never colliding, and lead_intake_id referencing an existing intake.
// Tests therefore assert database effects, not mock call counts.

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };

const UNIQUE_KEYS: Record<string, string[]> = {
  contacts: ['account_id', 'phone_normalized'],
  contact_tags: ['contact_id', 'tag_id'],
  lead_intakes: ['account_id', 'external_id'],
  deals: ['lead_intake_id'],
  notifications: ['user_id', 'lead_intake_id'],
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
    };
  }

  from(table: string) {
    if (!(table in this.tables)) throw new Error(`unexpected table ${table}`);
    return new FakeQuery(this, table);
  }

  counts(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.tables).map(([k, v]) => [k, v.length]));
  }

  rawInsert(table: string, row: Row): Row {
    const full: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...row };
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
      if (!['conversation_assigned', 'lead_received'].includes(String(row.type))) {
        return { code: '23514', message: 'notification type not allowed' };
      }
      if (row.lead_intake_id && !this.tables.lead_intakes.some((i) => i.id === row.lead_intake_id)) {
        return { code: '23503', message: 'notification lead intake missing' };
      }
    }
    return null;
  }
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
  private deleting = false;
  private updateValues: Row | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';
  private rangeFrom = 0;
  private rangeTo = Number.POSITIVE_INFINITY;

  constructor(
    private db: FakeLeadDb,
    private table: string
  ) {}

  select() {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((r) => r[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((r) => values.includes(r[column]));
    return this;
  }
  ilikeAnyOf(column: string, patterns: string[]) {
    this.filters.push((r) => patterns.some((p) => matchesIlike(r[column], p)));
    return this;
  }
  order() {
    return this;
  }
  limit() {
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
  /** Only the `ignoreDuplicates` form the tag resolver uses. */
  upsert(rows: Row | Row[], options: { ignoreDuplicates?: boolean } = {}) {
    if (!options.ignoreDuplicates) throw new Error('unsupported upsert');
    this.insertRows = Array.isArray(rows) ? rows : [rows];
    this.ignoreDuplicates = true;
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

  private async exec(): Promise<{ data: unknown; error: unknown }> {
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
    const rows = this.db.tables[this.table]
      .filter((r) => this.filters.every((f) => f(r)))
      .slice(this.rangeFrom, this.rangeTo + 1);
    return this.shape(rows);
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
