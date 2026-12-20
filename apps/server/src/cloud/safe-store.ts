import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import type { SyncEntityType } from '@restrobill/shared';
import { readCloudConfig, type CloudRoleConfig } from './role';

/** One entity document on its way to, or coming back from, the safe store. */
export interface SafeDoc {
  type: SyncEntityType;
  id: string;
  op: 'upsert' | 'delete';
  changedAt: string;
  /** null for a delete. */
  doc: Record<string, unknown> | null;
}

export class SafeStoreUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeStoreUnavailable';
  }
}

/**
 * The cloud's durable store: PostgreSQL (Neon in production).
 *
 * Rows live in the same `entities` table the sync work in PR #8 created, so a
 * cloud that was already receiving copies from a PC keeps every row it has.
 * Everything is scoped to one restaurant_id, which is checked on every call -
 * one restaurant can never read or write another's rows.
 */
@Injectable()
export class SafeStoreService implements OnModuleDestroy {
  private readonly logger = new Logger('SafeStore');
  private pool: Pool | null = null;
  readonly config: CloudRoleConfig;

  constructor(config?: CloudRoleConfig) {
    this.config = config ?? readCloudConfig();
  }

  get enabled(): boolean {
    return this.config.role === 'cloud';
  }

  get pinPepper(): string {
    return this.config.pinPepper;
  }

  private getPool(): Pool {
    if (!this.enabled) {
      throw new SafeStoreUnavailable('The safe store is only used when this process runs as the cloud.');
    }
    if (!this.pool) {
      this.pool = new Pool({
        connectionString: this.config.databaseUrl,
        max: 4,
        // Neon closes idle connections; keep the pool small and patient rather
        // than letting a request fail while the database is waking up.
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 30_000,
        // Without these a connection to something that is not PostgreSQL - a
        // wrong port, or a connection wedged by a dropped network - waits for
        // an answer that never comes, and the request (or the start-up) hangs
        // for ever instead of failing and saying so.
        query_timeout: 30_000,
        statement_timeout: 30_000,
        ssl: /sslmode=require|neon\.tech/i.test(this.config.databaseUrl)
          ? { rejectUnauthorized: true }
          : undefined,
      });
      this.pool.on('error', (err: Error) => this.logger.warn(`Idle PostgreSQL client: ${err.message}`));
    }
    return this.pool;
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    if (pool) await pool.end().catch(() => undefined);
  }

  /** Cheap liveness probe used by Doctor and the status light. */
  async ping(): Promise<boolean> {
    try {
      await this.getPool().query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Creates what stage B needs in the safe store. Safe to run repeatedly, and
   * safe on a database that apps/cloud's own migrations already created:
   * nothing here drops or rewrites an existing column.
   */
  async ensureSchema(): Promise<void> {
    const statements: string[] = [
      `CREATE TABLE IF NOT EXISTS restaurants (
         id         UUID PRIMARY KEY,
         name       TEXT NOT NULL DEFAULT '',
         timezone   TEXT NOT NULL DEFAULT 'Asia/Kolkata',
         created_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
      `CREATE TABLE IF NOT EXISTS entities (
         restaurant_id     UUID    NOT NULL,
         entity_type       TEXT    NOT NULL,
         entity_id         TEXT    NOT NULL,
         seq               BIGINT  NOT NULL,
         data              JSONB   NOT NULL,
         deleted           BOOLEAN NOT NULL DEFAULT false,
         source_changed_at TIMESTAMPTZ,
         received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
         PRIMARY KEY (restaurant_id, entity_type, entity_id)
       )`,
      // Records which side wrote the row.
      `ALTER TABLE entities ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'pc'`,
      // Per-restaurant change number for rows the cloud itself writes.
      `CREATE TABLE IF NOT EXISTS cloud_entity_counter (
         restaurant_id UUID   PRIMARY KEY,
         last_seq      BIGINT NOT NULL DEFAULT 0
       )`,
      // Staff PIN hashes, encrypted with PIN_PEPPER (see pin-vault.ts). These
      // are deliberately NOT part of the entity documents, so they never reach
      // an owner report or a paired PC's copy.
      `CREATE TABLE IF NOT EXISTS staff_pin_verifiers (
         restaurant_id UUID NOT NULL,
         user_id       TEXT NOT NULL,
         sealed        TEXT NOT NULL,
         updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         PRIMARY KEY (restaurant_id, user_id)
       )`,
      // A cloud-written row has no billing PC behind it, so device_ref - added
      // by the apps/cloud migrations, absent on a database this method created -
      // must be allowed to be empty. Guarded by the catalog so that it is not an
      // error either way.
      `DO $do$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
            WHERE table_name = 'entities' AND column_name = 'device_ref'
         ) THEN
           ALTER TABLE entities ALTER COLUMN device_ref DROP NOT NULL;
         END IF;
       END
       $do$`,
    ];

    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const stmt of statements) await client.query(stmt);
      await client.query(
        `INSERT INTO restaurants (id, name) VALUES ($1, '') ON CONFLICT (id) DO NOTHING`,
        [this.config.restaurantId],
      );
      await client.query(
        `INSERT INTO cloud_entity_counter (restaurant_id) VALUES ($1) ON CONFLICT (restaurant_id) DO NOTHING`,
        [this.config.restaurantId],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new SafeStoreUnavailable(`The safe store could not be prepared: ${(e as Error).message}`);
    } finally {
      client.release();
    }
  }

  /**
   * Writes a batch of documents in ONE transaction. Either every document in
   * the batch is durable in PostgreSQL when this resolves, or it throws and
   * nothing in the batch was kept - which is what lets the caller refuse to
   * tell the user "saved".
   */
  async putBatch(docs: SafeDoc[]): Promise<number> {
    if (docs.length === 0) return 0;
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const seq = await this.bumpCounter(client, docs.length);
      let n = seq - docs.length;
      for (const d of docs) {
        n += 1;
        await client.query(
          `INSERT INTO entities (restaurant_id, entity_type, entity_id, seq, data, deleted,
                                 source_changed_at, origin, received_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'cloud', now())
           ON CONFLICT (restaurant_id, entity_type, entity_id) DO UPDATE
             SET seq = EXCLUDED.seq,
                 data = EXCLUDED.data,
                 deleted = EXCLUDED.deleted,
                 source_changed_at = EXCLUDED.source_changed_at,
                 origin = 'cloud',
                 received_at = now()
           WHERE entities.seq < EXCLUDED.seq`,
          [
            this.config.restaurantId,
            d.type,
            d.id,
            n,
            JSON.stringify(d.doc ?? {}),
            d.op === 'delete',
            d.changedAt,
          ],
        );
      }
      await client.query('COMMIT');
      return docs.length;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new SafeStoreUnavailable(`PostgreSQL did not keep the change: ${(e as Error).message}`);
    } finally {
      client.release();
    }
  }

  private async bumpCounter(client: PoolClient, by: number): Promise<number> {
    const r = await client.query<{ last_seq: string }>(
      `INSERT INTO cloud_entity_counter (restaurant_id, last_seq) VALUES ($1, $2)
       ON CONFLICT (restaurant_id) DO UPDATE SET last_seq = cloud_entity_counter.last_seq + $2
       RETURNING last_seq`,
      [this.config.restaurantId, by],
    );
    return Number(r.rows[0].last_seq);
  }

  /**
   * Every live document for this restaurant, oldest change first, for the
   * rebuild on start. Deleted rows are left out: the rebuild starts from an
   * empty working copy, so a tombstone has nothing to undo.
   */
  async readAll(): Promise<SafeDoc[]> {
    const r = await this.getPool().query<{
      entity_type: string; entity_id: string; data: Record<string, unknown>;
      source_changed_at: Date | null; seq: string;
    }>(
      `SELECT entity_type, entity_id, data, source_changed_at, seq
         FROM entities
        WHERE restaurant_id = $1 AND deleted = false
        ORDER BY seq ASC`,
      [this.config.restaurantId],
    );
    return r.rows.map((row) => ({
      type: row.entity_type as SyncEntityType,
      id: row.entity_id,
      op: 'upsert' as const,
      changedAt: (row.source_changed_at ?? new Date(0)).toISOString(),
      doc: row.data,
    }));
  }

  /** Saves the encrypted PIN hashes for the given staff, in one transaction. */
  async putPinVerifiers(rows: { userId: string; sealed: string }[]): Promise<void> {
    if (rows.length === 0) return;
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const r of rows) {
        await client.query(
          `INSERT INTO staff_pin_verifiers (restaurant_id, user_id, sealed, updated_at)
           VALUES ($1,$2,$3, now())
           ON CONFLICT (restaurant_id, user_id) DO UPDATE
             SET sealed = EXCLUDED.sealed, updated_at = now()`,
          [this.config.restaurantId, r.userId, r.sealed],
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new SafeStoreUnavailable(`PostgreSQL did not keep the staff PIN: ${(e as Error).message}`);
    } finally {
      client.release();
    }
  }

  /** Reads every stored PIN hash for the rebuild. */
  async readPinVerifiers(): Promise<{ userId: string; sealed: string }[]> {
    const r = await this.getPool().query<{ user_id: string; sealed: string }>(
      `SELECT user_id, sealed FROM staff_pin_verifiers WHERE restaurant_id = $1`,
      [this.config.restaurantId],
    );
    return r.rows.map((row) => ({ userId: row.user_id, sealed: row.sealed }));
  }

  /** Forgets the PIN of a staff member who no longer exists. */
  async deletePinVerifiers(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await this.getPool().query(
      `DELETE FROM staff_pin_verifiers WHERE restaurant_id = $1 AND user_id = ANY($2::text[])`,
      [this.config.restaurantId, userIds],
    );
  }

  /** How many live documents the safe store holds (for Doctor and tests). */
  async count(): Promise<number> {
    const r = await this.getPool().query<{ n: string }>(
      `SELECT count(*)::text AS n FROM entities WHERE restaurant_id = $1 AND deleted = false`,
      [this.config.restaurantId],
    );
    return Number(r.rows[0].n);
  }
}
