import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import * as crypto from 'crypto';
import { readCloudConfig, type CloudRoleConfig } from './role';

/** One entity document on its way to, or coming back from, the safe store. */
export interface SafeDoc {
  type: string;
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
        connectionString: cleanConnectionString(this.config.databaseUrl),
        max: 4,
        // Neon closes idle connections; keep the pool small and patient rather
        // than letting a request fail while the database is waking up.
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 30_000,
        // Without this a connection to something that is not PostgreSQL - a wrong port, or a connection wedged by a dropped
        // network - waits for an answer that never comes, and the request (or the start-up) hangs for ever instead of failing
        // and saying so. It is checked here, not by the database: a start-up setting is refused by some connection poolers.
        query_timeout: 30_000,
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
      // Whether a person has already replaced the default PIN. The staff document does not carry it, but the first-run
      // wizard and the "you must change your PIN" screen depend on it, so it travels with the (sealed) PIN.
      `ALTER TABLE staff_pin_verifiers ADD COLUMN IF NOT EXISTS pin_changed_at TEXT`,
      // Standby PCs. A pairing code is shown once to the owner, valid for 15 minutes, used once; only its hash is kept.
      // A device token is shown once to the PC; only its hash is kept, and it can be revoked at any time.
      `CREATE TABLE IF NOT EXISTS standby_pairing_codes (
         restaurant_id UUID NOT NULL,
         code_hash     TEXT PRIMARY KEY,
         expires_at    TIMESTAMPTZ NOT NULL,
         used_at       TIMESTAMPTZ,
         created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
      `CREATE TABLE IF NOT EXISTS standby_devices (
         id            UUID PRIMARY KEY,
         restaurant_id UUID NOT NULL,
         label         TEXT NOT NULL DEFAULT '',
         token_hash    TEXT NOT NULL UNIQUE,
         created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         revoked_at    TIMESTAMPTZ,
         last_seen_at  TIMESTAMPTZ,
         last_after    BIGINT NOT NULL DEFAULT 0
       )`,
      // Things that differ after an emergency are never merged silently: both versions are kept here for the owner to choose.
      `CREATE TABLE IF NOT EXISTS standby_conflicts (
         id            UUID PRIMARY KEY,
         restaurant_id UUID NOT NULL,
         device_id     UUID,
         entity_type   TEXT NOT NULL,
         entity_id     TEXT NOT NULL,
         kind          TEXT NOT NULL,
         summary       TEXT NOT NULL,
         cloud_doc     JSONB,
         pc_doc        JSONB,
         status        TEXT NOT NULL DEFAULT 'open',
         created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
         resolved_at   TIMESTAMPTZ
       )`,
      // When the shop PC could not reach the cloud, and for how long (for the "Free or paid?" page).
      `CREATE TABLE IF NOT EXISTS standby_episodes (
         id            UUID PRIMARY KEY,
         restaurant_id UUID NOT NULL,
         device_id     UUID NOT NULL,
         started_at    TIMESTAMPTZ NOT NULL,
         ended_at      TIMESTAMPTZ NOT NULL,
         seconds       INT NOT NULL,
         UNIQUE (restaurant_id, device_id, started_at)
       )`,
      // Small cloud-wide settings (for example the shop PC's address that screens move to in an emergency).
      `CREATE TABLE IF NOT EXISTS cloud_kv (
         restaurant_id UUID NOT NULL,
         key           TEXT NOT NULL,
         value         TEXT NOT NULL,
         PRIMARY KEY (restaurant_id, key)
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
      type: row.entity_type,
      id: row.entity_id,
      op: 'upsert' as const,
      changedAt: (row.source_changed_at ?? new Date(0)).toISOString(),
      doc: row.data,
    }));
  }

  /** Saves the encrypted PIN hashes for the given staff, in one transaction. */
  async putPinVerifiers(rows: { userId: string; sealed: string; pinChangedAt: string | null }[]): Promise<void> {
    if (rows.length === 0) return;
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      for (const r of rows) {
        await client.query(
          `INSERT INTO staff_pin_verifiers (restaurant_id, user_id, sealed, pin_changed_at, updated_at)
           VALUES ($1,$2,$3,$4, now())
           ON CONFLICT (restaurant_id, user_id) DO UPDATE
             SET sealed = EXCLUDED.sealed, pin_changed_at = EXCLUDED.pin_changed_at, updated_at = now()`,
          [this.config.restaurantId, r.userId, r.sealed, r.pinChangedAt],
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
  async readPinVerifiers(): Promise<{ userId: string; sealed: string; pinChangedAt: string | null }[]> {
    const r = await this.getPool().query<{ user_id: string; sealed: string; pin_changed_at: string | null }>(
      `SELECT user_id, sealed, pin_changed_at FROM staff_pin_verifiers WHERE restaurant_id = $1`,
      [this.config.restaurantId],
    );
    return r.rows.map((row) => ({ userId: row.user_id, sealed: row.sealed, pinChangedAt: row.pin_changed_at }));
  }

  /** Forgets the PIN of a staff member who no longer exists. */
  async deletePinVerifiers(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await this.getPool().query(
      `DELETE FROM staff_pin_verifiers WHERE restaurant_id = $1 AND user_id = ANY($2::text[])`,
      [this.config.restaurantId, userIds],
    );
  }

  // ─── Standby PCs ───────────────────────────────────────────────────────────

  private static hash(v: string): string {
    return crypto.createHash('sha256').update(v).digest('hex');
  }

  /** A short code the owner reads out or types on the PC. No look-alike characters. Valid 15 minutes, once. */
  async createPairingCode(): Promise<{ code: string; expiresAt: string }> {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let i = 0; i < 8; i++) raw += alphabet[bytes[i] % alphabet.length];
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    const r = await this.getPool().query<{ expires_at: Date }>(
      `INSERT INTO standby_pairing_codes (restaurant_id, code_hash, expires_at)
       VALUES ($1, $2, now() + interval '15 minutes') RETURNING expires_at`,
      [this.config.restaurantId, SafeStoreService.hash(code)],
    );
    return { code, expiresAt: r.rows[0].expires_at.toISOString() };
  }

  /** Trades a valid code for a device token (returned ONCE). The code cannot be used again. */
  async redeemPairingCode(code: string, label: string): Promise<{ token: string; deviceRef: string } | null> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const used = await client.query(
        `UPDATE standby_pairing_codes SET used_at = now()
          WHERE code_hash = $1 AND restaurant_id = $2 AND used_at IS NULL AND expires_at > now()
        RETURNING code_hash`,
        [SafeStoreService.hash(code.trim().toUpperCase()), this.config.restaurantId],
      );
      if (used.rowCount === 0) { await client.query('ROLLBACK'); return null; }
      const token = crypto.randomBytes(32).toString('base64url');
      const deviceRef = crypto.randomUUID();
      await client.query(
        `INSERT INTO standby_devices (id, restaurant_id, label, token_hash) VALUES ($1,$2,$3,$4)`,
        [deviceRef, this.config.restaurantId, label.slice(0, 80), SafeStoreService.hash(token)],
      );
      await client.query('COMMIT');
      return { token, deviceRef };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new SafeStoreUnavailable(`Pairing could not be saved: ${(e as Error).message}`);
    } finally {
      client.release();
    }
  }

  /** The device that owns this token, or null if it is unknown or has been revoked. */
  async authDevice(token: string): Promise<{ id: string; label: string } | null> {
    if (!token) return null;
    const r = await this.getPool().query<{ id: string; label: string }>(
      `UPDATE standby_devices SET last_seen_at = now()
        WHERE token_hash = $1 AND restaurant_id = $2 AND revoked_at IS NULL
      RETURNING id, label`,
      [SafeStoreService.hash(token), this.config.restaurantId],
    );
    return r.rows[0] ?? null;
  }

  async listDevices(): Promise<{ id: string; label: string; createdAt: string; lastSeenAt: string | null; lastAfter: number; revoked: boolean }[]> {
    const r = await this.getPool().query(
      `SELECT id, label, created_at, last_seen_at, last_after, revoked_at IS NOT NULL AS revoked
         FROM standby_devices WHERE restaurant_id = $1 ORDER BY created_at`,
      [this.config.restaurantId],
    );
    return r.rows.map((x) => ({
      id: x.id, label: x.label, createdAt: new Date(x.created_at).toISOString(),
      lastSeenAt: x.last_seen_at ? new Date(x.last_seen_at).toISOString() : null,
      lastAfter: Number(x.last_after), revoked: x.revoked,
    }));
  }

  async revokeDevice(id: string): Promise<boolean> {
    const r = await this.getPool().query(
      `UPDATE standby_devices SET revoked_at = now() WHERE id = $1 AND restaurant_id = $2 AND revoked_at IS NULL`,
      [id, this.config.restaurantId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async noteDeviceProgress(deviceId: string, after: number): Promise<void> {
    await this.getPool().query(
      `UPDATE standby_devices SET last_after = GREATEST(last_after, $2) WHERE id = $1`,
      [deviceId, after],
    );
  }

  /**
   * What changed after change number `after`, oldest first, tombstones included, never cloud-only records.
   * Safe because changes are written one batch at a time (see CloudFlushService), so a lower number can never
   * appear after a higher one has been read.
   */
  async readChanges(after: number, limit: number, excludeTypes: string[]): Promise<{
    changes: { type: string; id: string; seq: number; deleted: boolean; changedAt: string; doc: Record<string, unknown> | null }[];
    lastSeq: number;
    hasMore: boolean;
    headSeq: number;
  }> {
    const rows = await this.getPool().query<{
      entity_type: string; entity_id: string; seq: string; deleted: boolean;
      source_changed_at: Date | null; data: Record<string, unknown>;
    }>(
      `SELECT entity_type, entity_id, seq, deleted, source_changed_at, data
         FROM entities
        WHERE restaurant_id = $1 AND seq > $2 AND NOT (entity_type = ANY($4::text[]))
        ORDER BY seq ASC LIMIT $3`,
      [this.config.restaurantId, after, limit + 1, excludeTypes],
    );
    const head = await this.getPool().query<{ last_seq: string }>(
      `SELECT last_seq FROM cloud_entity_counter WHERE restaurant_id = $1`, [this.config.restaurantId],
    );
    const page = rows.rows.slice(0, limit);
    return {
      changes: page.map((r) => ({
        type: r.entity_type, id: r.entity_id, seq: Number(r.seq), deleted: r.deleted,
        changedAt: (r.source_changed_at ?? new Date(0)).toISOString(), doc: r.deleted ? null : r.data,
      })),
      lastSeq: page.length ? Number(page[page.length - 1].seq) : after,
      hasMore: rows.rows.length > limit,
      headSeq: Number(head.rows[0]?.last_seq ?? 0),
    };
  }

  /** Latest time any staff PIN was saved, so a PC can skip downloading the PINs when nothing changed. */
  async pinsVersion(): Promise<number> {
    const r = await this.getPool().query<{ v: string | null }>(
      `SELECT (extract(epoch from max(updated_at)) * 1000)::bigint AS v FROM staff_pin_verifiers WHERE restaurant_id = $1`,
      [this.config.restaurantId],
    );
    return Number(r.rows[0]?.v ?? 0);
  }

  // ─── Conflicts, outages, small settings ────────────────────────────────────

  async addConflicts(deviceId: string, rows: {
    entityType: string; entityId: string; kind: string; summary: string;
    cloudDoc: Record<string, unknown> | null; pcDoc: Record<string, unknown> | null;
  }[]): Promise<number> {
    let n = 0;
    for (const r of rows) {
      // a PC that sends the same batch again must not make the same conflict twice
      const same = await this.getPool().query(
        `SELECT 1 FROM standby_conflicts
          WHERE restaurant_id=$1 AND entity_type=$2 AND entity_id=$3 AND kind=$4 AND status='open' AND pc_doc IS NOT DISTINCT FROM $5::jsonb`,
        [this.config.restaurantId, r.entityType, r.entityId, r.kind, r.pcDoc === null ? null : JSON.stringify(r.pcDoc)],
      );
      if (same.rowCount) continue;
      await this.getPool().query(
        `INSERT INTO standby_conflicts (id, restaurant_id, device_id, entity_type, entity_id, kind, summary, cloud_doc, pc_doc)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [crypto.randomUUID(), this.config.restaurantId, deviceId, r.entityType, r.entityId, r.kind, r.summary,
          r.cloudDoc === null ? null : JSON.stringify(r.cloudDoc), r.pcDoc === null ? null : JSON.stringify(r.pcDoc)],
      );
      n += 1;
    }
    return n;
  }

  async listConflicts(status: 'open' | 'all'): Promise<{
    id: string; entityType: string; entityId: string; kind: string; summary: string; status: string;
    cloudDoc: unknown; pcDoc: unknown; createdAt: string; resolvedAt: string | null;
  }[]> {
    const r = await this.getPool().query(
      `SELECT * FROM standby_conflicts WHERE restaurant_id=$1 ${status === 'open' ? "AND status='open'" : ''} ORDER BY created_at DESC LIMIT 200`,
      [this.config.restaurantId],
    );
    return r.rows.map((x) => ({
      id: x.id, entityType: x.entity_type, entityId: x.entity_id, kind: x.kind, summary: x.summary, status: x.status,
      cloudDoc: x.cloud_doc, pcDoc: x.pc_doc, createdAt: new Date(x.created_at).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at).toISOString() : null,
    }));
  }

  async getConflict(id: string): Promise<{ id: string; entityType: string; entityId: string; status: string; pcDoc: Record<string, unknown> | null } | null> {
    const r = await this.getPool().query(`SELECT id, entity_type, entity_id, status, pc_doc FROM standby_conflicts WHERE id=$1 AND restaurant_id=$2`, [id, this.config.restaurantId]);
    const x = r.rows[0];
    return x ? { id: x.id, entityType: x.entity_type, entityId: x.entity_id, status: x.status, pcDoc: x.pc_doc } : null;
  }

  async resolveConflict(id: string, status: 'used_pc' | 'kept_cloud' | 'dismissed'): Promise<void> {
    await this.getPool().query(
      `UPDATE standby_conflicts SET status=$3, resolved_at=now() WHERE id=$1 AND restaurant_id=$2 AND status='open'`,
      [id, this.config.restaurantId, status],
    );
  }

  async openConflictCount(): Promise<number> {
    const r = await this.getPool().query<{ n: string }>(`SELECT count(*)::text n FROM standby_conflicts WHERE restaurant_id=$1 AND status='open'`, [this.config.restaurantId]);
    return Number(r.rows[0].n);
  }

  async addEpisodes(deviceId: string, eps: { startedAt: string; endedAt: string; seconds: number }[]): Promise<void> {
    for (const e of eps) {
      await this.getPool().query(
        `INSERT INTO standby_episodes (id, restaurant_id, device_id, started_at, ended_at, seconds)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (restaurant_id, device_id, started_at) DO NOTHING`,
        [crypto.randomUUID(), this.config.restaurantId, deviceId, e.startedAt, e.endedAt, Math.max(0, Math.round(e.seconds))],
      );
    }
  }

  async episodeStats(days: number): Promise<{ count: number; totalSeconds: number; longestSeconds: number; since: string }> {
    const r = await this.getPool().query<{ n: string; total: string | null; longest: string | null }>(
      `SELECT count(*)::text n, sum(seconds)::text total, max(seconds)::text longest FROM standby_episodes
        WHERE restaurant_id=$1 AND started_at > now() - ($2 || ' days')::interval`,
      [this.config.restaurantId, String(days)],
    );
    return {
      count: Number(r.rows[0].n), totalSeconds: Number(r.rows[0].total ?? 0), longestSeconds: Number(r.rows[0].longest ?? 0),
      since: new Date(Date.now() - days * 86400_000).toISOString(),
    };
  }

  async kvGet(key: string): Promise<string | null> {
    const r = await this.getPool().query<{ value: string }>(`SELECT value FROM cloud_kv WHERE restaurant_id=$1 AND key=$2`, [this.config.restaurantId, key]);
    return r.rows[0]?.value ?? null;
  }

  async kvSet(key: string, value: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO cloud_kv (restaurant_id, key, value) VALUES ($1,$2,$3) ON CONFLICT (restaurant_id, key) DO UPDATE SET value=EXCLUDED.value`,
      [this.config.restaurantId, key, value],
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

/**
 * Neon's "Connect" box can add `channel_binding=require` to the address. The PostgreSQL driver used here does not support it
 * and would refuse to connect, so it is taken out. The connection is still encrypted (sslmode=require stays).
 */
export function cleanConnectionString(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete('channel_binding');
    return u.toString();
  } catch {
    return url;
  }
}
