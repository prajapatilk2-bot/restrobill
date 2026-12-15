import 'reflect-metadata';
import { Pool } from 'pg';
import { poolConfig } from '../db/db.service';
import { MIGRATIONS } from '../db/migrations';

/** Applies pending migrations and exits. Used by the restore tool and tests. */
export async function runMigrations(databaseUrl: string): Promise<string[]> {
  const pool = new Pool(poolConfig(databaseUrl));
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(727274)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const m of MIGRATIONS) {
      if (done.has(m.name)) continue;
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [m.name]);
      applied.push(m.name);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
  return applied;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  runMigrations(url)
    .then((a) => console.log(a.length ? `Applied: ${a.join(', ')}` : 'Database is up to date'))
    .catch((e: Error) => {
      console.error(`Migration failed: ${e.message}`);
      process.exit(1);
    });
}
