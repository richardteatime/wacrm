import { randomUUID } from 'node:crypto';

// Test-only in-memory Supabase stand-in for the Lead Ads config APIs.
// It models what migration 073 enforces, so route tests observe database
// effects instead of mock call counts:
//   - `client(user)` is the user-scoped SSR client: RLS limits every row
//     to the caller's account, config writes need admin+, and column
//     grants hide the encrypted secret columns (SELECT of one fails with
//     42501, like PostgreSQL).
//   - `service()` is the service-role client: no RLS, every column.
//   - UNIQUE (account_id) and UNIQUE (page_id) on the config table.
// Only the query shapes the routes use are implemented.

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code: string; message: string } | null };

export interface FakeUser {
  id: string;
  accountId: string;
  role: 'owner' | 'admin' | 'agent' | 'viewer';
}

const CONFIG = 'meta_lead_ads_configs';
const CONFIG_USER_COLUMNS = new Set([
  'id',
  'account_id',
  'app_id',
  'page_id',
  'page_name',
  'created_at',
  'updated_at',
]);
const ADMIN_ROLES = new Set(['owner', 'admin']);

export class FakeConfigDb {
  tables: Record<string, Row[]> = { [CONFIG]: [], lead_intakes: [], deals: [] };
  /** Every query a user-scoped client ran, as `table:operation`. */
  userOps: string[] = [];
  failSelect: Record<string, boolean> = {};

  client(user: FakeUser | null) {
    return {
      auth: {
        getUser: async () =>
          user
            ? { data: { user: { id: user.id } }, error: null }
            : { data: { user: null }, error: { message: 'no session' } },
      },
      from: (table: string) => new FakeQuery(this, table, user ?? 'anon'),
    };
  }

  service() {
    return { from: (table: string) => new FakeQuery(this, table, 'service') };
  }
}

class FakeQuery implements PromiseLike<Result> {
  private filters: ((r: Row) => boolean)[] = [];
  private columns: string[] | null = null;
  private op: 'select' | 'insert' | 'update' = 'select';
  private payload: Row | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';

  constructor(
    private db: FakeConfigDb,
    private table: string,
    private actor: FakeUser | 'anon' | 'service'
  ) {}

  select(columns = '*') {
    this.columns = columns === '*' ? null : columns.split(',').map((c) => c.trim());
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
  order() {
    return this;
  }
  limit() {
    return this;
  }
  insert(row: Row) {
    this.op = 'insert';
    this.payload = row;
    return this;
  }
  update(patch: Row) {
    this.op = 'update';
    this.payload = patch;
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
  then<T1 = Result, T2 = never>(
    onfulfilled?: ((value: Result) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): PromiseLike<T1 | T2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  private denied(message: string): Result {
    return { data: null, error: { code: '42501', message } };
  }

  private async exec(): Promise<Result> {
    const { actor, table } = this;
    if (actor === 'anon') return this.denied('permission denied');
    if (actor !== 'service') {
      if (table === 'profiles') {
        return this.shape([{ account_id: actor.accountId, account_role: actor.role }]);
      }
      if (table === 'accounts') return this.shape([{ id: actor.accountId, name: 'Synthetic' }]);
      this.db.userOps.push(`${table}:${this.op}`);
      if (table === CONFIG) {
        // Read and RETURNING columns need a column SELECT grant.
        const read = this.columns ?? (this.op === 'select' ? ['*'] : []);
        if (read.some((c) => c === '*' || !CONFIG_USER_COLUMNS.has(c))) {
          return this.denied('permission denied for column');
        }
        if (this.op !== 'select' && !ADMIN_ROLES.has(actor.role)) {
          return this.denied('new row violates row-level security policy');
        }
      }
    }
    if (!(table in this.db.tables)) throw new Error(`unexpected table ${table}`);
    if (this.op === 'select' && this.db.failSelect[table]) {
      return { data: null, error: { code: '08006', message: 'simulated outage' } };
    }
    const visible = (r: Row) => actor === 'service' || r.account_id === (actor as FakeUser).accountId;
    const rows = this.db.tables[table];

    if (this.op === 'insert') {
      const row: Row = {
        id: randomUUID(),
        created_at: '2026-01-15T10:00:00.000Z',
        updated_at: '2026-01-15T10:00:00.000Z',
        page_name: null,
        ...this.payload,
      };
      if (!visible(row)) return this.denied('new row violates row-level security policy');
      const conflict = this.uniqueConflict(row, null);
      if (conflict) return conflict;
      rows.push(row);
      return this.shape([row]);
    }

    const matched = rows.filter((r) => visible(r) && this.filters.every((f) => f(r)));
    if (this.op === 'update') {
      for (const r of matched) {
        const next = { ...r, ...this.payload };
        const conflict = this.uniqueConflict(next, r);
        if (conflict) return conflict;
        Object.assign(r, this.payload);
      }
    }
    return this.shape(matched);
  }

  private uniqueConflict(row: Row, self: Row | null): Result | null {
    if (this.table !== CONFIG) return null;
    const clash = this.db.tables[CONFIG].some(
      (e) => e !== self && (e.account_id === row.account_id || e.page_id === row.page_id)
    );
    return clash ? { data: null, error: { code: '23505', message: 'duplicate key' } } : null;
  }

  private shape(rows: Row[]): Result {
    const project = (r: Row) =>
      this.columns ? Object.fromEntries(this.columns.map((c) => [c, r[c] ?? null])) : { ...r };
    const out = rows.map(project);
    if (this.mode === 'many') return { data: out, error: null };
    if (this.mode === 'single' && out.length !== 1) {
      return { data: null, error: { code: 'PGRST116', message: 'not single' } };
    }
    return { data: out[0] ?? null, error: null };
  }
}
