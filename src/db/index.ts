import { readFileSync } from 'node:fs';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export interface Query {
  <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db {
  query: Query;
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** Postgres when DATABASE_URL is set, otherwise an in-process PGlite (tests, evals, local runs). */
export async function openDb(url = process.env.DATABASE_URL, dataDir = process.env.PGLITE_DIR): Promise<Db> {
  const db = url ? postgres(url) : await embedded(dataDir);
  await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  await seed(db);
  return db;
}

function postgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const run = (c: pg.Pool | pg.PoolClient): Query =>
    async <T>(sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows as T[];
  return {
    query: run(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(run(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => void (await pool.query(sql)),
    close: () => pool.end(),
  };
}

async function embedded(dataDir?: string): Promise<Db> {
  const lite = new PGlite(dataDir);
  await lite.waitReady;
  const run = (c: Pick<PGlite, 'query'>): Query =>
    async <T>(sql: string, params: unknown[] = []) => (await c.query<T>(sql, params)).rows;
  return {
    query: run(lite),
    tx: (fn) => lite.transaction((t) => fn(run(t as unknown as PGlite))) as Promise<never>,
    exec: async (sql) => void (await lite.exec(sql)),
    close: () => lite.close(),
  };
}

const load = (file: string) =>
  JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), 'utf8')) as Record<string, unknown>[];

async function seed(db: Db) {
  const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM dishes');
  if (n > 0) return;
  await db.tx(async (q) => {
    const insert = (table: string, file: string) =>
      q(
        `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb) ON CONFLICT DO NOTHING`,
        [JSON.stringify(load(file))],
      );
    await insert('restaurants', 'restaurants.json');
    await insert('dishes', 'dishes.json');
  });
}
