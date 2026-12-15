import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { MIGRATIONS } from './migrations';

const CONNECTION_ERROR_CODES = new Set(['57P01', '57P02', '57P03', '08000', '08001', '08003', '08006', '53300']);
const CONNECTION_ERROR_NAMES = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND'];

export function isConnectionError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e.code && (CONNECTION_ERROR_CODES.has(e.code) || CONNECTION_ERROR_NAMES.includes(e.code))) return true;
  return /Connection terminated|connection timeout|timeout exceeded when trying to connect/i.test(e.message ?? '');
}

/** Builds pool settings for Neon (TLS, short idle so the database can sleep) or a local Postgres. */
export function poolConfig(connectionString: string): ConstructorParameters<typeof Pool>[0] {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  url.searchParams.delete('sslmode');
  url.searchParams.delete('channel_binding');
  const useSsl = process.env.DATABASE_SSL === 'off' ? false : !local;
  return {
    connectionString: url.toString(),
    ssl: useSsl ? { rejectUnauthorized: true } : false,
    max: parseInt(process.env.DB_POOL_MAX ?? '4', 10),
    idleTimeoutMillis: 10_000, // let idle connections close so Neon can scale to zero
    connectionTimeoutMillis: 20_000, // Neon may need a few seconds to wake up
  };
}

@Injectable()
export class DbService implements OnApplicationShutdown {
  private readonly logger = new Logger(DbService.name);
  readonly pool: Pool;

  constructor() {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    this.pool = new Pool(poolConfig(url));
    // An idle connection dropped by Neon must not crash the process.
    this.pool.on('error', (err) => this.logger.warn(`Idle database connection dropped: ${err.message}`));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }

  async query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
    try {
      return await this.pool.query<R>(sql, params);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      this.logger.warn(`Database connection problem, retrying once: ${(err as Error).message}`);
      return this.pool.query<R>(sql, params);
    }
  }

  /** Runs fn in one transaction. fn must be safe to run twice (retried once on a dropped connection). */
  async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      let client: PoolClient | null = null;
      try {
        client = await this.pool.connect();
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        client.release();
        return out;
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => undefined);
          client.release(isConnectionError(err) ? (err as Error) : undefined);
        }
        if (attempt < 2 && isConnectionError(err)) {
          this.logger.warn(`Connection lost mid-transaction, retrying: ${(err as Error).message}`);
          continue;
        }
        throw err;
      }
    }
  }

  async migrate(): Promise<string[]> {
    const applied: string[] = [];
    await this.tx(async (c) => {
      // Transaction-level lock: safe with Neon's pooled (pgbouncer) connections.
      await c.query('SELECT pg_advisory_xact_lock(727274)');
      await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      const done = new Set((await c.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
      for (const m of MIGRATIONS) {
        if (done.has(m.name)) continue;
        await c.query(m.sql);
        await c.query('INSERT INTO schema_migrations(name) VALUES($1)', [m.name]);
        applied.push(m.name);
      }
    });
    if (applied.length) this.logger.log(`Applied migrations: ${applied.join(', ')}`);
    return applied;
  }
}
