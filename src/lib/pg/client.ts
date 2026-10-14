import { Pool, types, type PoolClient, type QueryResultRow } from 'pg';
import { createLogger } from '@/lib/logger';
import { processSingleton } from '@/lib/core/processSingleton';

const logger = createLogger('postgres');

/**
 * The process-wide connection pool.
 *
 * Postgres holds what SQLite cannot serve well: the embedding vectors, which
 * are searched by index rather than by reading every row into the process. The
 * rest of the data still lives in the SQLite files next to it, so this pool is
 * deliberately small — a background worker and a handful of API routes.
 */
// `bigint` and `numeric` arrive as strings by default, because they can hold
// values a JS number cannot. Everything stored in them here — millisecond
// timestamps, file sizes, counters — fits comfortably, and the callers compare
// them against numbers, so they are parsed on the way in rather than at every
// use site.
types.setTypeParser(types.builtins.INT8, value => Number(value));
types.setTypeParser(types.builtins.NUMERIC, value => Number(value));

// One pool per process — see processSingleton. A copy per chunk opened up to
// PG_POOL_MAX connections each.
const pgState = processSingleton('pg', () => ({ pool: null as Pool | null }));
const schemaReady = processSingleton('pgSchemaReady', () => new Map<string, Promise<void>>());

export function isPostgresConfigured(): boolean {
  return Boolean(process.env['DATABASE_URL']);
}

export function getPool(): Pool {
  if (pgState.pool) return pgState.pool;
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is not set');

  const pool = new Pool({
    connectionString,
    max: Number(process.env['PG_POOL_MAX'] ?? 8),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // A pooled connection dropped by the server must not take the process with
  // it: the pool replaces it on the next acquire.
  pool.on('error', error => logger.error('Idle client error', { message: error.message }));
  pgState.pool = pool;
  return pool;
}

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await getPool().query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Creates what is missing, once per process and per schema.
 *
 * Keyed by name because several modules own their own tables and each has its
 * own migration; a single shared promise would run whichever ran first and
 * silently skip the rest. Kept as a promise rather than a flag so concurrent
 * callers wait for the same run instead of racing to create the same objects.
 */
export function ensureSchema(name: string, migrate: () => Promise<void>): Promise<void> {
  const existing = schemaReady.get(name);
  if (existing) return existing;
  const started = migrate().catch(error => {
    schemaReady.delete(name);
    throw error;
  });
  schemaReady.set(name, started);
  return started;
}
