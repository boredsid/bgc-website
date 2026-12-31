import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Tests only: migration 045 in an in-memory Postgres, behind just enough of the
// Supabase client for the bot's own queries.

export async function openTestDb(): Promise<PGlite> {
  // Timestamps as PostgREST writes them, to the microsecond.
  const db = new PGlite({ parsers: { 1184: (v: string) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00') } });
  await db.exec(`create role anon; create role authenticated; create role service_role; create role analytics_ro;
    create schema analytics; alter default privileges in schema public grant all on tables to anon;
    grant usage on schema public to anon, authenticated, service_role;`);
  const sql = readFileSync(fileURLToPath(new URL('../../../supabase/migrations/045_instagram_bot.sql', import.meta.url).href), 'utf8');
  await db.exec(sql);
  await db.exec(sql); // must be safe to run twice
  return db;
}

type Result = { data: any; error: { message: string } | null };

/** Nested selects, like contacts:corporate_lead_contacts(id, name): the column that points back at the parent. */
const PARENT_COLUMN: Record<string, string> = { corporate_lead_contacts: 'lead_id' };
const nested = (columns: string, parent: string) => columns.replace(/(\w+):(\w+)\(([^)]*)\)/g, (_, alias, table, inner) =>
  `(select coalesce(json_agg(n), '[]') from (select ${inner} from public.${table} t where t.${PARENT_COLUMN[table]} = ${parent}.id) n) as ${alias}`);

const toJson = (value: any): any =>
  value instanceof Date ? value.toISOString()
    : Array.isArray(value) ? value.map(toJson)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]))
        : value;

class Query implements PromiseLike<Result> {
  private verb = 'select';
  private columns = '*';
  private returning = false;
  private rows: Record<string, unknown>[] = [];
  private conflict = '';
  private where: string[] = [];
  private params: unknown[] = [];
  private tail = '';
  private one: 'single' | 'maybe' | null = null;
  constructor(private db: PGlite, private table: string) {}

  private param(value: unknown) { this.params.push(value); return `$${this.params.length}`; }
  private filter(sql: string) { this.where.push(sql); return this; }
  select(columns = '*') { this.columns = columns; this.returning = true; return this; }
  insert(rows: any) { this.verb = 'insert'; this.rows = [rows].flat(); return this; }
  upsert(rows: any, o: { onConflict: string; ignoreDuplicates?: boolean }) {
    this.insert(rows);
    const set = Object.keys(this.rows[0]).map((k) => `${k} = excluded.${k}`).join(', ');
    this.conflict = ` on conflict (${o.onConflict}) do ${o.ignoreDuplicates ? 'nothing' : `update set ${set}`}`;
    return this;
  }
  update(row: any) { this.verb = 'update'; this.rows = [row]; return this; }
  delete() { this.verb = 'delete'; return this; }
  eq(c: string, v: unknown) { return this.filter(`${c} = ${this.param(v)}`); }
  neq(c: string, v: unknown) { return this.filter(`${c} <> ${this.param(v)}`); }
  lt(c: string, v: unknown) { return this.filter(`${c} < ${this.param(v)}`); }
  lte(c: string, v: unknown) { return this.filter(`${c} <= ${this.param(v)}`); }
  gt(c: string, v: unknown) { return this.filter(`${c} > ${this.param(v)}`); }
  ilike(c: string, v: string) { return this.filter(`${c} ilike ${this.param(v)}`); }
  is(c: string, _v: null) { return this.filter(`${c} is null`); }
  not(c: string, _op: 'is', _v: null) { return this.filter(`${c} is not null`); }
  gte(c: string, v: unknown) { return this.filter(`${c} >= ${this.param(v)}`); }
  in(c: string, v: unknown[]) { return this.filter(v.length ? `${c}::text in (${v.map((x) => this.param(x)).join(', ')})` : 'false'); }
  order(c: string, o?: { ascending?: boolean; nullsFirst?: boolean }) { this.tail += `${this.tail ? ',' : ' order by'} ${c}${o?.ascending === false ? ' desc' : ''}${o?.nullsFirst ? ' nulls first' : ''}`; return this; }
  limit(n: number) { this.tail += ` limit ${n}`; return this; }
  single() { this.one = 'single'; return this; }
  maybeSingle() { this.one = 'maybe'; return this; }

  private sql(): string {
    const where = () => (this.where.length ? ` where ${this.where.join(' and ')}` : '');
    const back = this.returning ? ` returning ${this.columns}` : '';
    const table = `public.${this.table}`;
    if (this.verb === 'insert') {
      const keys = Object.keys(this.rows[0]);
      const values = this.rows.map((r) => `(${keys.map((k) => this.param(r[k])).join(', ')})`).join(', ');
      return `insert into ${table} (${keys.join(', ')}) values ${values}${this.conflict}${back}`;
    }
    if (this.verb === 'update') {
      const set = Object.entries(this.rows[0]).map(([k, v]) => `${k} = ${this.param(v)}`).join(', ');
      return `update ${table} set ${set}${where()}${back}`;
    }
    if (this.verb === 'delete') return `delete from ${table}${where()}${back}`;
    return `select ${nested(this.columns, table)} from ${table}${where()}${this.tail}`;
  }

  private async run(): Promise<Result> {
    try {
      const { rows } = await this.db.query(this.sql(), this.params);
      const data = toJson(rows);
      if (!this.one) return { data, error: null };
      if (data.length > 1 || (this.one === 'single' && !data.length)) return { data: null, error: { message: `${data.length} rows` } };
      return { data: data[0] ?? null, error: null };
    } catch (err) {
      return { data: null, error: { message: (err as Error).message } };
    }
  }
  then<A, B>(ok?: ((r: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, fail);
  }
}

export function supabaseOver(db: PGlite): any {
  return {
    from: (table: string) => new Query(db, table),
    rpc: async (name: string, args: Record<string, unknown> = {}): Promise<Result> => {
      try {
        const keys = Object.keys(args);
        const call = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
        const { rows } = await db.query<{ r: unknown }>(`select public.${name}(${call}) as r`, Object.values(args));
        return { data: toJson(rows[0].r), error: null };
      } catch (err) {
        return { data: null, error: { message: (err as Error).message } };
      }
    },
  };
}
